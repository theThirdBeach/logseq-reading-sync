import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import model from "../src/model.js";
import engine from "../src/sync-engine.js";
import { createGraphWriter } from "../src/graph-writer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PLUGIN_ID = "logseq-reading-sync";

function stripColon(s) {
  return String(s == null ? "" : s).replace(/^:+/, "");
}

function createStrictDbLogseqMock(preset = {}) {
  let nextId = 1000;
  let nextUuid = 1;

  const entitiesById = new Map(); // id -> entity (pages, blocks, ref value entities)
  const pages = new Map(); // uuid -> page
  const blocks = new Map(); // uuid -> block
  const tags = (preset.tags || []).map((t) => ({ ...t }));
  const properties = (preset.properties || []).map((p) => ({ ...p }));
  const tagProperties = new Map(); // tagUuid -> Set(propIdent)

  const writeCalls = [];
  const addedTags = [];
  const upsertedProps = [];
  const createdProps = [];
  const createdTags = [];
  const attachedTagProps = [];
  const journalBlocks = [];
  const journals = new Map();

  function recordWrite(method, args) {
    writeCalls.push({ method, args });
  }

  function findPropDef(keyOrIdent) {
    const clean = stripColon(keyOrIdent);
    const low = clean.toLowerCase();
    return (
      properties.find(
        (p) =>
          stripColon(p["db/ident"] || p.ident || "").toLowerCase() === low ||
          String(p["block/title"] || p.title || "").toLowerCase() === low
      ) || null
    );
  }

  function getPropIdent(propDef, fallback) {
    if (!propDef) return stripColon(fallback);
    return stripColon(propDef["db/ident"] || propDef.ident || fallback);
  }

  function isRefPropDef(propDef) {
    if (!propDef) return false;
    const vt = stripColon(propDef["db/valueType"] || "").toLowerCase();
    if (vt === "db.type/ref") return true;
    const pt = stripColon(propDef["logseq.property/type"] || "").toLowerCase();
    return pt === "default" && vt !== "db.type/string" && vt !== "db.type/boolean";
  }

  function findPage(nameOrUuid) {
    if (nameOrUuid === undefined || nameOrUuid === null) return null;
    if (typeof nameOrUuid === "number") {
      const e = entitiesById.get(nameOrUuid);
      return e && e.kind === "page" ? e : null;
    }
    const low = String(nameOrUuid).toLowerCase();
    for (const p of pages.values()) {
      if (
        p.uuid.toLowerCase() === low ||
        p.name === low ||
        String(p.title || "").toLowerCase() === low
      ) {
        return p;
      }
    }
    return null;
  }

  function findTag(tagIdOrUuid) {
    if (tagIdOrUuid === undefined || tagIdOrUuid === null) return null;
    return (
      tags.find(
        (t) =>
          t.uuid === tagIdOrUuid ||
          t.id === tagIdOrUuid ||
          t["db/id"] === tagIdOrUuid ||
          stripColon(t.ident || t["db/ident"] || "") === stripColon(tagIdOrUuid)
      ) || null
    );
  }

  function expandPullAttr(entity, rawAttr, refPullFields) {
    const attr = stripColon(rawAttr);
    if (attr === "db/id") return entity.id;
    if (attr === "block/uuid") return entity.uuid;
    if (attr === "block/title") return entity.title !== undefined ? entity.title : entity["block/title"];
    if (attr === "block/content") return entity.content !== undefined ? entity.content : entity["block/content"];
    if (attr === "block/name") return entity.name;
    if (attr === "block/tags") return entity.tags || [];
    if (attr === "block/properties") return { ...(entity.properties || {}) };
    if (attr === "block/page") {
      if (entity.pageId === undefined) return undefined;
      if (refPullFields) {
        const out = {};
        for (const f of refPullFields) {
          const fk = stripColon(f);
          if (fk === "db/id") out[fk] = entity.pageId;
        }
        return out;
      }
      return { "db/id": entity.pageId };
    }
    if (attr === "db/ident") return entity["db/ident"] || entity.ident;
    if (attr === "logseq.property/type") return entity["logseq.property/type"];
    if (attr === "db/cardinality") return entity["db/cardinality"];
    if (attr === "db/valueType") return entity["db/valueType"];
    if (attr === "logseq.property/hide?") return entity["logseq.property/hide?"];

    const val = entity.properties ? entity.properties[attr] : undefined;
    if (val === undefined) return undefined;
    if (refPullFields) {
      if (val && typeof val === "object" && val["db/id"] !== undefined) {
        const target = entitiesById.get(val["db/id"]);
        if (!target) return val;
        const pulled = {};
        for (const f of refPullFields) {
          const fk = stripColon(f);
          pulled[fk] = fk === "db/id" ? target.id : target[fk] ?? target.title;
        }
        return pulled;
      }
      if (Array.isArray(val)) {
        return val.map((item) => {
          if (item && typeof item === "object" && item["db/id"] !== undefined) {
            const target = entitiesById.get(item["db/id"]);
            if (!target) return item;
            const pulled = {};
            for (const f of refPullFields) {
              const fk = stripColon(f);
              pulled[fk] = fk === "db/id" ? target.id : target[fk] ?? target.title;
            }
            return pulled;
          }
          return item;
        });
      }
    }
    return val;
  }

  function buildPulledObject(entity, specStr) {
    const out = {};
    const tokenRe = /\{:([^\s{}]+)\s+\[([^\]]+)\]\}/g;
    let remaining = specStr;
    let m;
    while ((m = tokenRe.exec(specStr)) !== null) {
      const attr = m[1];
      const subAttrs = m[2].trim().split(/\s+/);
      const val = expandPullAttr(entity, attr, subAttrs);
      if (val !== undefined) out[attr] = val;
      remaining = remaining.replace(m[0], " ");
    }
    for (const tok of remaining.trim().split(/\s+/).filter(Boolean)) {
      const attr = stripColon(tok);
      const val = expandPullAttr(entity, attr, null);
      if (val !== undefined) out[attr] = val;
    }
    return out;
  }

  function resolveChildNode(child) {
    if (preset.returnBlockUuidTuples) {
      return ["uuid", child.uuid];
    }
    return {
      id: child.id,
      uuid: child.uuid,
      title: child.title,
      content: child.title, // DB graphs store text in title; keep content synced for convenience
      // REAL DB BEHAVIOR: omit flat un-namespaced "reading-sync-id" from tree nodes
      properties: { ...child.properties },
      children: buildTree(child.uuid)
    };
  }

  function buildTree(parentUuid) {
    const out = [];
    for (const b of blocks.values()) {
      if (b.parentUuid === parentUuid) {
        out.push(resolveChildNode(b));
      }
    }
    return out;
  }

  function storePropertyValue(targetEntity, propKey, value, options) {
    const propDef = findPropDef(propKey);
    const storedKey = propDef ? getPropIdent(propDef, propKey) : stripColon(propKey);

    if (options && options.entityId === true) {
      if (Array.isArray(value)) {
        targetEntity.properties[storedKey] = value.map((id) => ({ "db/id": id }));
      } else {
        targetEntity.properties[storedKey] = { "db/id": value };
      }
      return;
    }

    if (propDef && isRefPropDef(propDef)) {
      // Wrap db.type/ref string values in a child entity with {"db/id": refId} and "block/title": value
      const refId = nextId++;
      const refEntity = {
        id: refId,
        "db/id": refId,
        "block/title": String(value),
        title: String(value),
        kind: "ref-value"
      };
      entitiesById.set(refId, refEntity);
      targetEntity.properties[storedKey] = { "db/id": refId };
      return;
    }

    targetEntity.properties[storedKey] = value;
  }

  function allDbEntities() {
    return [...pages.values(), ...blocks.values()];
  }

  const api = {
    baseInfo: { id: PLUGIN_ID },
    App: {
      async checkCurrentIsDbGraph() {
        return true;
      }
    },
    DB: {
      async datascriptQuery(query, ...args) {
        const q = String(query || "");

        // 1. All DB properties query
        if (q.includes(":logseq.class/Property")) {
          return properties.map((p) => [{ ...p }]);
        }

        // 2. Property by :db/ident
        const identMatch = q.match(/\[\?p\s+:db\/ident\s+:([^\s\]]+)\]/);
        if (identMatch) {
          const targetIdent = stripColon(identMatch[1]);
          const found = properties.find(
            (p) => stripColon(p["db/ident"] || p.ident || "") === targetIdent
          );
          return found ? [[{ ...found }]] : [];
        }

        // 3. Entity tags query: [:find (pull ?t ...) :in $ ?p :where [?p :block/tags ?t]]
        if (q.includes("[?p :block/tags ?t]")) {
          if (!q.includes(":in $ ?p") || args.length < 1) {
            throw new Error(`Strict DB mock: missing :in $ ?p binding in query: ${q}`);
          }
          const entity = entitiesById.get(args[0]);
          if (!entity) return [];
          return (entity.tags || []).map((tId) => {
            const tagObj = findTag(tId);
            return [tagObj ? { "db/id": tagObj.id, "db/ident": tagObj["db/ident"] || tagObj.ident, "block/uuid": tagObj.uuid, "block/title": tagObj.title } : { "block/uuid": tId }];
          });
        }

        const pullSpecMatch = q.match(/pull\s+\?b\s+\[(.+)\]\)/);
        const pullSpec = pullSpecMatch ? pullSpecMatch[1] : ":db/id :block/uuid :block/title :block/name :block/properties";

        // 4. Per-page block index query: [:find (pull ?b [...]) :in $ ?pageId :where [?b :block/page ?pageId] [?b :attr _]]
        const pageBlockMatch = q.match(/\[\?b\s+:block\/page\s+\?pageId\]\s+\[\?b\s+:([^\s\]]+)\s+_\]/);
        if (pageBlockMatch) {
          if (!q.includes(":in $ ?pageId") || args.length < 1) {
            throw new Error(`Strict DB mock: missing :in $ ?pageId binding in query: ${q}`);
          }
          const pageId = args[0];
          const attr = stripColon(pageBlockMatch[1]);
          const propDef = findPropDef(attr);
          const isRefAttr = Boolean(propDef && isRefPropDef(propDef));

          // Enforce ref vs scalar pull syntax mismatch if requested
          const pullsAttrAsRef = new RegExp(`\\{:${attr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+\\[`).test(pullSpec);
          if (isRefAttr && !pullsAttrAsRef && preset.strictPullValueType !== false) {
            // Returning unexpanded ref map still works in real Datascript, so check binding only on :target queries
          }

          const results = [];
          for (const b of blocks.values()) {
            if (b.pageId !== pageId) continue;
            if (b.properties && Object.prototype.hasOwnProperty.call(b.properties, attr)) {
              results.push([buildPulledObject(b, pullSpec)]);
            }
          }
          return results;
        }

        // 5. Graph-wide ref lookup: :in $ ?target :where [?b :attr ?v] [?v :block/title ?target]
        const refLookupMatch = q.match(/\[\?b\s+:([^\s\]]+)\s+\?v\]\s+\[\?v\s+:block\/title\s+\?target\]/);
        if (refLookupMatch) {
          if (!q.includes(":in $ ?target") || args.length < 1) {
            throw new Error(`Strict DB mock: missing :in $ ?target binding in query: ${q}`);
          }
          const attr = stripColon(refLookupMatch[1]);
          const target = args[0];
          const propDef = findPropDef(attr);
          if (propDef && !isRefPropDef(propDef)) {
            throw new Error(
              `Strict DB mock: cannot traverse :block/title on scalar property :${attr} (valueType=${propDef["db/valueType"]})`
            );
          }
          if (!propDef) return [];
          const out = [];
          for (const e of allDbEntities()) {
            const val = e.properties ? e.properties[attr] : undefined;
            if (val && typeof val === "object" && val["db/id"] !== undefined) {
              const refEnt = entitiesById.get(val["db/id"]);
              if (refEnt && (refEnt["block/title"] === target || refEnt.title === target)) {
                out.push([buildPulledObject(e, pullSpec)]);
              }
            }
          }
          return out;
        }

        // 6. Graph-wide scalar lookup: :in $ ?target :where [?b :attr ?target]
        const scalarLookupMatch = q.match(/\[\?b\s+:([^\s\]]+)\s+\?target\]/);
        if (scalarLookupMatch) {
          if (!q.includes(":in $ ?target") || args.length < 1) {
            throw new Error(`Strict DB mock: missing :in $ ?target binding in query: ${q}`);
          }
          const attr = stripColon(scalarLookupMatch[1]);
          const target = args[0];
          const propDef = findPropDef(attr);
          if (propDef && isRefPropDef(propDef) && typeof target === "string") {
            throw new Error(
              `Strict DB mock: cannot query db.type/ref attribute :${attr} with raw string "${target}"`
            );
          }
          if (!propDef) return [];
          const out = [];
          for (const e of allDbEntities()) {
            const val = e.properties ? e.properties[attr] : undefined;
            if (val === target) {
              out.push([buildPulledObject(e, pullSpec)]);
            }
          }
          return out;
        }

        // 7. Page attribute scan: [:find (pull ?b [...]) :where [?b :block/name _] [?b :attr _]]
        const pageScanMatch = q.match(/\[\?b\s+:block\/name\s+_\]\s+\[\?b\s+:([^\s\]]+)\s+_\]/);
        if (pageScanMatch) {
          const attr = stripColon(pageScanMatch[1]);
          const propDef = findPropDef(attr);
          if (!propDef) return [];
          const out = [];
          for (const p of pages.values()) {
            if (p.properties && Object.prototype.hasOwnProperty.call(p.properties, attr)) {
              out.push([buildPulledObject(p, pullSpec)]);
            }
          }
          return out;
        }

        // 8. Graph-wide attribute scan: [:find (pull ?b [...]) :where [?b :attr _]]
        const globalAttrScanMatch = q.match(/:where\s+\[\?b\s+:([^\s\]]+)\s+_\]\s*\]$/);
        if (globalAttrScanMatch) {
          const attr = stripColon(globalAttrScanMatch[1]);
          const propDef = findPropDef(attr);
          if (!propDef) return [];
          const out = [];
          for (const e of allDbEntities()) {
            if (e.properties && Object.prototype.hasOwnProperty.call(e.properties, attr)) {
              out.push([buildPulledObject(e, pullSpec)]);
            }
          }
          return out;
        }

        return [];
      }
    },
    Editor: {
      async getAllTags() {
        return tags.map((t) => ({ ...t }));
      },
      async getAllProperties() {
        return properties.map((p) => ({ ...p }));
      },
      async getProperty(key) {
        const found = findPropDef(key);
        return found ? { ...found } : null;
      },
      async upsertProperty(key, schema) {
        recordWrite("upsertProperty", { key, schema });
        createdProps.push({ key, schema });
        const cleanKey = stripColon(key);
        const namespacedIdent = cleanKey.includes("/")
          ? cleanKey
          : `plugin.property.${PLUGIN_ID}/${cleanKey}`;
        const existing = findPropDef(namespacedIdent);
        if (existing) return existing.id;

        const propType = (schema && schema.type) || "default";
        const valueType =
          propType === "string" || propType === "url"
            ? "db.type/string"
            : propType === "number"
              ? "db.type/number"
              : propType === "checkbox"
                ? "db.type/boolean"
                : "db.type/ref";
        const cardinality =
          schema && schema.cardinality === "many" ? "db.cardinality/many" : "db.cardinality/one";
        const created = {
          id: nextId,
          "db/id": nextId,
          uuid: `prop-${nextUuid++}`,
          title: cleanKey,
          "block/title": cleanKey,
          ident: namespacedIdent,
          "db/ident": `:${namespacedIdent}`,
          type: "property",
          "logseq.property/type": propType,
          "db/cardinality": cardinality,
          "db/valueType": valueType,
          "logseq.property/hide?": Boolean(schema && schema.hide)
        };
        nextId++;
        properties.push(created);
        return created.id;
      },
      async createTag(tagName) {
        recordWrite("createTag", { tagName });
        createdTags.push(tagName);
        const created = {
          id: nextId,
          "db/id": nextId,
          uuid: `tag-${tagName.toLowerCase()}`,
          title: tagName,
          "block/title": tagName,
          ident: `user.class/${tagName}`,
          "db/ident": `:user.class/${tagName}`
        };
        nextId++;
        tags.push(created);
        return created;
      },
      async addTagProperty(tagUuidOrId, propIdent) {
        recordWrite("addTagProperty", { tagUuidOrId, propIdent });
        attachedTagProps.push({ tagUuidOrId, propIdent });
        const tag = findTag(tagUuidOrId);
        if (tag) {
          if (!tagProperties.has(tag.uuid)) tagProperties.set(tag.uuid, new Set());
          tagProperties.get(tag.uuid).add(stripColon(propIdent));
        }
      },
      async getPage(nameOrUuid) {
        const p = findPage(nameOrUuid);
        if (!p) return null;
        return { ...p, properties: { ...p.properties }, tags: [...p.tags] };
      },
      async createPage(name) {
        recordWrite("createPage", { name });
        const id = nextId++;
        const page = {
          id,
          "db/id": id,
          uuid: `page-${nextUuid++}`,
          kind: "page",
          title: name,
          "block/title": name,
          name: name.toLowerCase(),
          properties: {},
          tags: []
        };
        entitiesById.set(id, page);
        pages.set(page.uuid, page);
        if (typeof preset.onPageCreated === "function") {
          preset.onPageCreated(page);
        }
        return { ...page, properties: { ...page.properties }, tags: [...page.tags] };
      },
      async addBlockTag(blockUuid, tagUuidOrId) {
        recordWrite("addBlockTag", { blockUuid, tagUuidOrId });
        addedTags.push({ blockUuid, tagUuidOrId });
        const target = pages.get(blockUuid) || blocks.get(blockUuid);
        const tag = findTag(tagUuidOrId);
        const storedTagRef = tag ? tag.id : tagUuidOrId;
        if (target && !target.tags.includes(storedTagRef)) {
          target.tags.push(storedTagRef);
        }
        if (target && tag && typeof preset.onTagAdded === "function") {
          await preset.onTagAdded(target, tag, api);
        }
      },
      async getPageProperties(uuidOrName) {
        const p = findPage(uuidOrName);
        return p ? { ...p.properties } : {};
      },
      async getBlockProperties(uuid) {
        const b = blocks.get(uuid);
        if (!b) return {};
        // Return resolved ref values like Logseq DB does for pull/properties inspection
        const out = {};
        for (const [k, v] of Object.entries(b.properties)) {
          if (v && typeof v === "object" && v["db/id"] !== undefined) {
            const refEnt = entitiesById.get(v["db/id"]);
            out[k] = refEnt ? { "db/id": refEnt.id, "block/title": refEnt["block/title"] || refEnt.title } : v;
          } else {
            out[k] = v;
          }
        }
        return out;
      },
      async upsertBlockProperty(uuid, key, value, options) {
        recordWrite("upsertBlockProperty", { uuid, key, value, options });
        upsertedProps.push({ uuid, key, value, options });
        const target = pages.get(uuid) || blocks.get(uuid);
        if (!target) return;
        storePropertyValue(target, key, value, options);
      },
      async getPageBlocksTree(pageUuid) {
        return buildTree(pageUuid);
      },
      async getBlock(uuid, opts) {
        const b = blocks.get(uuid);
        if (!b) return null;
        return {
          id: b.id,
          uuid: b.uuid,
          pageId: b.pageId,
          parentUuid: b.parentUuid,
          title: b.title,
          content: b.title,
          properties: { ...b.properties },
          tags: [...b.tags],
          children: opts && opts.includeChildren ? buildTree(b.uuid) : undefined
        };
      },
      async appendBlockInPage(pageUuid, content) {
        recordWrite("appendBlockInPage", { pageUuid, content });
        const page = pages.get(pageUuid) || journals.get(pageUuid);
        if (journals.has(pageUuid)) {
          const id = nextId++;
          const jb = {
            id,
            "db/id": id,
            uuid: `jblk-${nextUuid++}`,
            kind: "block",
            pageUuid,
            parentUuid: pageUuid,
            title: content,
            content,
            properties: {},
            tags: []
          };
          journalBlocks.push(jb);
          entitiesById.set(id, jb);
          blocks.set(jb.uuid, jb);
          return { ...jb, children: [] };
        }
        const id = nextId++;
        const blk = {
          id,
          "db/id": id,
          uuid: `blk-${nextUuid++}`,
          kind: "block",
          pageId: page ? page.id : undefined,
          parentUuid: pageUuid,
          title: content,
          content,
          properties: {},
          tags: []
        };
        entitiesById.set(id, blk);
        blocks.set(blk.uuid, blk);
        return { ...blk, children: [] };
      },
      async prependBlockInPage(pageUuid, content) {
        recordWrite("prependBlockInPage", { pageUuid, content });
        const page = pages.get(pageUuid) || journals.get(pageUuid);
        const id = nextId++;
        const blk = {
          id,
          "db/id": id,
          uuid: `blk-${nextUuid++}`,
          kind: "block",
          pageId: page ? page.id : undefined,
          parentUuid: pageUuid,
          title: content,
          content,
          properties: {},
          tags: []
        };
        entitiesById.set(id, blk);
        // Prepend to the front of blocks Map to emulate Logseq ordering
        const existingEntries = Array.from(blocks.entries());
        blocks.clear();
        blocks.set(blk.uuid, blk);
        for (const [k, v] of existingEntries) blocks.set(k, v);
        return { ...blk, children: [] };
      },
      async insertBlock(targetUuid, content, opts) {
        recordWrite("insertBlock", { targetUuid, content, opts });
        const parentBlock = blocks.get(targetUuid);
        const parentPage = pages.get(targetUuid);
        const parentUuid = opts && opts.sibling === false ? targetUuid : parentBlock?.parentUuid;
        const pageId = parentPage ? parentPage.id : parentBlock ? parentBlock.pageId : undefined;
        const id = nextId++;
        const blk = {
          id,
          "db/id": id,
          uuid: `blk-${nextUuid++}`,
          kind: "block",
          pageId,
          parentUuid,
          title: content,
          content,
          properties: {},
          tags: []
        };
        entitiesById.set(id, blk);
        if (opts && opts.before) {
          const existingEntries = Array.from(blocks.entries());
          blocks.clear();
          blocks.set(blk.uuid, blk);
          for (const [k, v] of existingEntries) blocks.set(k, v);
        } else {
          blocks.set(blk.uuid, blk);
        }
        return { ...blk, children: [] };
      },
      async updateBlock(uuid, content) {
        recordWrite("updateBlock", { uuid, content });
        const b = blocks.get(uuid);
        if (b) {
          b.title = content;
          b.content = content;
        }
      },
      async createJournalPage(date) {
        recordWrite("createJournalPage", { date });
        const key = date instanceof Date ? date.toISOString().slice(0, 10) : String(date);
        if (!journals.has(key)) {
          const j = { uuid: `journal-${key}`, name: key, title: key };
          journals.set(key, j);
          journals.set(j.uuid, j);
        }
        return journals.get(key);
      }
    }
  };

  function seedRefEntity(title) {
    const id = nextId++;
    const refEnt = { id, "db/id": id, "block/title": title, title, kind: "ref-value" };
    entitiesById.set(id, refEnt);
    return refEnt;
  }

  function seedPage(name, extra = {}) {
    const id = nextId++;
    const page = {
      id,
      "db/id": id,
      uuid: extra.uuid || `page-${nextUuid++}`,
      kind: "page",
      title: name,
      "block/title": name,
      name: name.toLowerCase(),
      properties: { ...(extra.properties || {}) },
      tags: [...(extra.tags || [])]
    };
    entitiesById.set(id, page);
    pages.set(page.uuid, page);
    return page;
  }

  function seedBlock(page, parentUuid, text, extra = {}) {
    const id = nextId++;
    const blk = {
      id,
      "db/id": id,
      uuid: extra.uuid || `blk-${nextUuid++}`,
      kind: "block",
      pageId: page.id,
      parentUuid,
      title: text,
      content: text,
      properties: { ...(extra.properties || {}) },
      tags: [...(extra.tags || [])]
    };
    entitiesById.set(id, blk);
    blocks.set(blk.uuid, blk);
    return blk;
  }

  return {
    api,
    entitiesById,
    pages,
    blocks,
    tags,
    properties,
    tagProperties,
    writeCalls,
    addedTags,
    upsertedProps,
    createdProps,
    createdTags,
    attachedTagProps,
    journalBlocks,
    seedRefEntity,
    seedPage,
    seedBlock
  };
}

function toMdCamelCase(key) {
  const parts = String(key || "").trim().split(/[-_\s]+/).filter(Boolean);
  if (parts.length <= 1) return parts[0] ? parts[0].toLowerCase() : "";
  return parts
    .map((part, idx) => {
      const low = part.toLowerCase();
      return idx === 0 ? low : low.charAt(0).toUpperCase() + low.slice(1);
    })
    .join("");
}

function createMarkdownLogseqMock(opts = {}) {
  let nextId = 1;
  const pages = new Map();
  const blocks = new Map();
  const journals = new Map();
  const journalBlocks = [];
  const propWrites = [];

  function findPage(nameOrUuid) {
    const low = String(nameOrUuid || "").toLowerCase();
    for (const p of pages.values()) {
      if (p.uuid.toLowerCase() === low || p.name === low || String(p.title || "").toLowerCase() === low) {
        return p;
      }
    }
    return null;
  }

  function syncPagePropsFromPreBlock(page, preBlock) {
    const rawProps = preBlock && preBlock.properties ? preBlock.properties : {};
    const camelProps = {};
    const textValues = {};
    for (const [k, v] of Object.entries(rawProps)) {
      const ck = toMdCamelCase(k);
      camelProps[ck] = v;
      textValues[ck] = typeof v === "string" ? v : String(v);
    }
    page.properties = camelProps;
    page.propertiesTextValues = textValues;
    preBlock.content = Object.entries(rawProps)
      .map(([k, v]) => `${k}:: ${v}`)
      .join("\n");
    preBlock.title = preBlock.content;
  }

  function clonePage(p) {
    return {
      ...p,
      properties: { ...(p.properties || {}) },
      propertiesTextValues: { ...(p.propertiesTextValues || {}) }
    };
  }

  function buildTree(parentUuid) {
    const out = [];
    for (const b of blocks.values()) {
      if (b.parentUuid === parentUuid) {
        out.push({
          ...b,
          properties: { ...(b.properties || {}) },
          propertiesTextValues: { ...(b.propertiesTextValues || {}) },
          children: buildTree(b.uuid)
        });
      }
    }
    return out;
  }

  function parseInlinePropsForMock(text) {
    const out = {};
    for (const line of String(text || "").replace(/\r\n/g, "\n").split("\n")) {
      const m = line.match(/^([A-Za-z0-9_.*+!?'\-\/]+)::\s*(.*)$/);
      if (m) out[m[1].trim()] = m[2].trim();
    }
    return out;
  }

  function findPreBlockForPage(pageUuid) {
    for (const b of blocks.values()) {
      if (b.parentUuid === pageUuid && b["preBlock?"] === true) return b;
    }
    return null;
  }

  const api = {
    App: {
      async checkCurrentIsDbGraph() {
        return false;
      }
    },
    Editor: {
      async getAllPages() {
        return Array.from(pages.values()).map(clonePage);
      },
      async getPage(nameOrUuid) {
        const p = findPage(nameOrUuid);
        return p ? clonePage(p) : null;
      },
      async createPage(name, initialProps) {
        const page = {
          id: nextId++,
          uuid: `md-page-${nextId}`,
          name: name.toLowerCase(),
          title: name,
          properties: {},
          propertiesTextValues: {}
        };
        pages.set(page.uuid, page);
        const rawProps = { ...(initialProps || {}) };
        if (opts.createEmptyPagesWithoutPreBlock !== true) {
          const preBlock = {
            id: nextId++,
            uuid: `md-pre-${nextId}`,
            parentUuid: page.uuid,
            "preBlock?": true,
            content: "",
            title: "",
            properties: rawProps,
            propertiesTextValues: { ...rawProps }
          };
          blocks.set(preBlock.uuid, preBlock);
          syncPagePropsFromPreBlock(page, preBlock);
        }
        return clonePage(page);
      },
      async getPageProperties(uuidOrName) {
        const p = findPage(uuidOrName);
        return p ? { ...(p.properties || {}) } : {};
      },
      async upsertBlockProperty(uuid, key, value) {
        propWrites.push({ uuid, key, value });
        const b = blocks.get(uuid);
        if (b) {
          b.properties = b.properties || {};
          b.properties[key] = value;
          b.propertiesTextValues = b.propertiesTextValues || {};
          b.propertiesTextValues[toMdCamelCase(key)] = String(value);
          if (b["preBlock?"] === true) {
            const p = pages.get(b.parentUuid);
            if (p) syncPagePropsFromPreBlock(p, b);
          }
          return;
        }
        const p = pages.get(uuid);
        if (p) {
          const pre = findPreBlockForPage(p.uuid);
          if (pre) {
            pre.properties = pre.properties || {};
            pre.properties[key] = value;
            syncPagePropsFromPreBlock(p, pre);
          } else {
            p.properties[toMdCamelCase(key)] = value;
          }
        }
      },
      async getPageBlocksTree(pageUuid) {
        return buildTree(pageUuid);
      },
      async getBlock(uuid, opts2) {
        const b = blocks.get(uuid);
        if (!b) return null;
        return {
          ...b,
          properties: { ...(b.properties || {}) },
          children: opts2 && opts2.includeChildren ? buildTree(b.uuid) : undefined
        };
      },
      async prependBlockInPage(pageUuid, content) {
        const blk = {
          id: nextId++,
          uuid: `md-blk-${nextId}`,
          parentUuid: pageUuid,
          content,
          title: content,
          properties: parseInlinePropsForMock(content)
        };
        const entries = Array.from(blocks.entries());
        blocks.clear();
        blocks.set(blk.uuid, blk);
        for (const [k, v] of entries) blocks.set(k, v);
        return { ...blk, children: [] };
      },
      async appendBlockInPage(pageUuid, content) {
        if (journals.has(pageUuid)) {
          const jb = {
            id: nextId++,
            uuid: `md-jb-${nextId}`,
            pageUuid,
            parentUuid: pageUuid,
            content,
            title: content,
            properties: parseInlinePropsForMock(content)
          };
          journalBlocks.push(jb);
          blocks.set(jb.uuid, jb);
          return { ...jb, children: [] };
        }
        const blk = {
          id: nextId++,
          uuid: `md-blk-${nextId}`,
          parentUuid: pageUuid,
          content,
          title: content,
          properties: parseInlinePropsForMock(content)
        };
        blocks.set(blk.uuid, blk);
        return { ...blk, children: [] };
      },
      async insertBlock(targetUuid, content, insOpts) {
        const parentBlock = blocks.get(targetUuid);
        const parentUuid = insOpts && insOpts.sibling === false ? targetUuid : parentBlock?.parentUuid;
        const blk = {
          id: nextId++,
          uuid: `md-blk-${nextId}`,
          parentUuid,
          content,
          title: content,
          properties: parseInlinePropsForMock(content)
        };
        if (insOpts && insOpts.before) {
          const entries = Array.from(blocks.entries());
          blocks.clear();
          blocks.set(blk.uuid, blk);
          for (const [k, v] of entries) blocks.set(k, v);
        } else if (insOpts && insOpts.sibling === true && insOpts.before === false && targetUuid && blocks.has(targetUuid)) {
          const entries = Array.from(blocks.entries());
          blocks.clear();
          for (const [k, v] of entries) {
            blocks.set(k, v);
            if (k === targetUuid) {
              blocks.set(blk.uuid, blk);
            }
          }
        } else {
          blocks.set(blk.uuid, blk);
        }
        return { ...blk, children: [] };
      },
      async updateBlock(uuid, content) {
        const b = blocks.get(uuid);
        if (b) {
          b.content = content;
          b.title = content;
          b.properties = parseInlinePropsForMock(content);
        }
      },
      async createJournalPage(date) {
        const key = date instanceof Date ? date.toISOString().slice(0, 10) : String(date);
        if (!journals.has(key)) {
          const j = { uuid: `md-j-${key}`, name: key, title: key };
          journals.set(key, j);
          journals.set(j.uuid, j);
        }
        return journals.get(key);
      }
    },
    DB: {
      async datascriptQuery(query, target) {
        const q = String(query || "");
        if (!q.includes(":reading-sync-id")) return [];
        const hasTargetParam = q.includes(":in $ ?target");
        const out = [];
        for (const b of blocks.values()) {
          if (b["preBlock?"] === true) continue;
          const inline = parseInlinePropsForMock(b.content);
          const sid =
            (b.properties && (b.properties["reading-sync-id"] || b.properties.readingSyncId)) ||
            inline["reading-sync-id"];
          if (!sid) continue;
          if (hasTargetParam && String(sid) !== String(target)) continue;
          out.push([
            {
              "block/uuid": b.uuid,
              "block/content": b.content,
              "block/properties": { ...(b.properties || {}), ...inline },
              "block/properties-text-values": { ...(b.propertiesTextValues || {}), ...inline },
              "block/pre-block?": Boolean(b["preBlock?"])
            }
          ]);
        }
        return out;
      }
    }
  };

  return { api, pages, blocks, journalBlocks, propWrites };
}

function makeAdLucemPreset(extra = {}) {
  return {
    tags: [
      { id: 2587, "db/id": 2587, uuid: "tag-ref", title: "Reference", "block/title": "Reference", ident: "user.class/reference-note-J20KKKDM", "db/ident": ":user.class/reference-note-J20KKKDM" },
      { id: 2597, "db/id": 2597, uuid: "tag-book", title: "Book", "block/title": "Book", ident: "user.class/book-VkIQs-aQ", "db/ident": ":user.class/book-VkIQs-aQ", "logseq.class/extends": 2587 },
      { id: 3637, "db/id": 3637, uuid: "tag-author", title: "Author", "block/title": "Author", ident: "user.class/Author-RK3MQlth", "db/ident": ":user.class/Author-RK3MQlth" },
      { id: 4001, "db/id": 4001, uuid: "tag-quote", title: "Quote", "block/title": "Quote", ident: "user.class/Quote-Q1", "db/ident": ":user.class/Quote-Q1" },
      { id: 4002, "db/id": 4002, uuid: "tag-question", title: "Question", "block/title": "Question", ident: "user.class/Question-Q2", "db/ident": ":user.class/Question-Q2" }
    ],
    properties: [
      {
        id: 2590, "db/id": 2590, uuid: "prop-author", title: "Author", "block/title": "Author",
        ident: "user.property/Creator-WQv4-lVJ", "db/ident": ":user.property/Creator-WQv4-lVJ",
        type: "property", "logseq.property/type": "node",
        "db/cardinality": "db.cardinality/one", "db/valueType": "db.type/ref"
      },
      {
        id: 3626, "db/id": 3626, uuid: "prop-year", title: "Year", "block/title": "Year",
        ident: "user.property/Year-Qk1UK2EF", "db/ident": ":user.property/Year-Qk1UK2EF",
        type: "property", "logseq.property/type": "default",
        "db/cardinality": "db.cardinality/one", "db/valueType": "db.type/ref"
      },
      {
        id: 90, "db/id": 90, uuid: "prop-url", title: "External URL", "block/title": "External URL",
        ident: "logseq.property.asset/external-url", "db/ident": ":logseq.property.asset/external-url",
        type: "property", "logseq.property/type": "string",
        "db/cardinality": "db.cardinality/one", "db/valueType": "db.type/string"
      },
      {
        id: 3627, "db/id": 3627, uuid: "prop-citation", title: "Citation", "block/title": "Citation",
        ident: "user.property/Citation-Ab1gtTtJ", "db/ident": ":user.property/Citation-Ab1gtTtJ",
        type: "property", "logseq.property/type": "default",
        "db/cardinality": "db.cardinality/one", "db/valueType": "db.type/ref"
      },
      {
        id: 62, "db/id": 62, uuid: "prop-status", title: "Status", "block/title": "Status",
        ident: "logseq.property/status", "db/ident": ":logseq.property/status",
        type: "property", "logseq.property/type": "default",
        "db/cardinality": "db.cardinality/one", "db/valueType": "db.type/ref"
      },
      ...(extra.extraProperties || [])
    ],
    ...extra
  };
}

function makeLegacyDemoPreset() {
  const refProps = [
    ["reading-sync-id", "plugin.property.logseq-reading-sync/reading-sync-id"],
    ["reading-sync-hash", "plugin.property.logseq-reading-sync/reading-sync-hash"],
    ["reading-sync-rendered-hash", "plugin.property.logseq-reading-sync/reading-sync-rendered-hash"],
    ["reading-sync-role", "plugin.property.logseq-reading-sync/reading-sync-role"]
  ].map(([title, ident], idx) => ({
    id: 500 + idx,
    "db/id": 500 + idx,
    uuid: `legacy-prop-${idx}`,
    title,
    "block/title": title,
    ident,
    "db/ident": `:${ident}`,
    type: "property",
    "logseq.property/type": "default",
    "db/cardinality": "db.cardinality/one",
    "db/valueType": "db.type/ref",
    "logseq.property/hide?": true
  }));

  return {
    tags: [
      { id: 10, "db/id": 10, uuid: "tag-book", title: "Book", "block/title": "Book", ident: "user.class/Book", "db/ident": ":user.class/Book" }
    ],
    properties: refProps
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test("Legacy Demo graph with db.type/ref tracking props produces ZERO duplicates across 3 consecutive syncs", async () => {
  const mock = createStrictDbLogseqMock(makeLegacyDemoPreset());
  const payload = [
    {
      book: model.normalizeBook({
        sourceId: "grimmory",
        externalBookId: "grimmory:book:7",
        title: "Meditations",
        authors: ["Marcus Aurelius"],
        year: "180"
      }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:NOTE:1",
          entryType: "NOTE",
          locator: "Book IV",
          note: "Control my mind.",
          text: "You have power over your mind."
        }),
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:HIGHLIGHT:2",
          entryType: "HIGHLIGHT",
          locator: "Book II",
          text: "Waste no more time."
        })
      ]
    }
  ];

  const settings = { syncSectionHeading: "Synced Highlights", entryLayout: "note-first" };

  const s1 = await engine.syncPayloads(mock.api, payload, settings);
  assert.equal(s1.added, 2);
  assert.equal(s1.errors.length, 0);

  // Confirm mock really wrapped tracking props in {"db/id": refId}
  const noteBlock = Array.from(mock.blocks.values()).find((b) =>
    b.title.includes("Control my mind.")
  );
  assert.ok(noteBlock);
  assert.equal(typeof noteBlock.properties["plugin.property.logseq-reading-sync/reading-sync-id"], "object");
  assert.ok(noteBlock.properties["plugin.property.logseq-reading-sync/reading-sync-id"]["db/id"]);

  const s2 = await engine.syncPayloads(mock.api, payload, settings);
  assert.equal(s2.added, 0);
  assert.equal(s2.updated, 0);
  assert.equal(s2.unchanged, 2);

  const s3 = await engine.syncPayloads(mock.api, payload, settings);
  assert.equal(s3.added, 0);
  assert.equal(s3.updated, 0);
  assert.equal(s3.unchanged, 2);

  assert.equal(mock.pages.size, 1);
  const matchingNotes = Array.from(mock.blocks.values()).filter((b) =>
    b.title.includes("Control my mind.")
  );
  assert.equal(matchingNotes.length, 1);
});

test("Fresh Demo graph reports missing metadata properties without creating them unless opted in", async () => {
  const freshMock = createStrictDbLogseqMock({ tags: [], properties: [] });
  const payload = [
    {
      book: model.normalizeBook({
        sourceId: "grimmory",
        externalBookId: "grimmory:book:1",
        title: "Atomic Habits",
        authors: ["James Clear"],
        year: "2018",
        publisher: "Avery"
      }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:HIGHLIGHT:1",
          entryType: "HIGHLIGHT",
          text: "Tiny changes, remarkable results."
        })
      ]
    }
  ];

  // Default: createMissingMetadataProperties is false
  const s1 = await engine.syncPayloads(freshMock.api, payload, { bookTag: "Book" });
  assert.deepEqual(s1.schemaReport.missingProperties, ["Author", "Year", "External URL", "Citation", "Status"]);
  const createdMetaKeys = freshMock.createdProps
    .map((c) => c.key)
    .filter((k) => !k.startsWith("reading-sync-"));
  assert.deepEqual(createdMetaKeys, []);
  assert.equal(freshMock.attachedTagProps.length, 0);

  // Opt-in: createMissingMetadataProperties is true
  const optInMock = createStrictDbLogseqMock({ tags: [], properties: [] });
  const s2 = await engine.syncPayloads(optInMock.api, payload, {
    bookTag: "Book",
    createMissingMetadataProperties: true
  });
  assert.deepEqual(s2.schemaReport.missingProperties, []);
  assert.deepEqual(s2.schemaReport.matchedProperties, ["Author", "Year", "External URL", "Citation", "Status"]);
  const createdOptIn = optInMock.createdProps
    .map((c) => c.key)
    .filter((k) => !k.startsWith("reading-sync-"));
  assert.deepEqual(createdOptIn, ["Author", "Year", "External URL", "Citation", "Status"]);
  assert.equal(optInMock.attachedTagProps.length, 5);
});

test("AdLucem graph detects node Author, prefers user.property over plugin.property, skips redundant Book tag, and respects Reference Jots template", async () => {
  const mock = createStrictDbLogseqMock(
    makeAdLucemPreset({
      extraProperties: [
        // Stale plugin property with same display title "Author" — must NOT win over user.property/Creator-WQv4-lVJ
        {
          id: 9999,
          "db/id": 9999,
          uuid: "stale-plugin-author",
          title: "Author",
          "block/title": "Author",
          ident: "plugin.property.some-other/Author",
          "db/ident": ":plugin.property.some-other/Author",
          type: "property",
          "logseq.property/type": "default",
          "db/cardinality": "db.cardinality/one",
          "db/valueType": "db.type/ref"
        }
      ],
      onTagAdded: async (target, tag, api) => {
        // Simulate #Book -> #Reference template creating "Reference Jots" with a prompt bullet
        if (target.kind === "page" && tag.uuid === "tag-book") {
          const jots = await api.Editor.appendBlockInPage(target.uuid, "Reference Jots");
          await api.Editor.insertBlock(jots.uuid, "Prompt: What is the core thesis?", { sibling: false });
        }
      }
    })
  );

  // Pre-create page already tagged #Book to verify addBlockTag is NOT called redundantly
  const existingBookPage = mock.seedPage("Pretagged Book", { tags: [2597] });
  mock.seedBlock(existingBookPage, existingBookPage.uuid, "Reference Jots");

  const payload = [
    {
      book: model.normalizeBook({
        sourceId: "grimmory",
        externalBookId: "grimmory:book:7",
        title: "Meditations",
        authors: ["Marcus Aurelius"],
        year: "180",
        externalUrl: "https://books.example.com/book/7"
      }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:NOTE:10",
          entryType: "NOTE",
          locator: "Book IV",
          note: "Control my mind.",
          text: "You have power over your mind."
        })
      ]
    },
    {
      book: model.normalizeBook({
        sourceId: "grimmory",
        externalBookId: "grimmory:book:8",
        title: "Pretagged Book",
        authors: ["Epictetus"]
      }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:HIGHLIGHT:11",
          entryType: "HIGHLIGHT",
          locator: "Ch 1",
          text: "Some things are in our control."
        })
      ]
    }
  ];

  const settings = {
    bookTag: "Book",
    syncSectionHeading: "Reference Jots",
    entryLayout: "note-first",
    authorProperty: "Author",
    yearProperty: "Year",
    urlProperty: "External URL",
    citationProperty: "Citation",
    statusProperty: "Status"
  };

  const stats = await engine.syncPayloads(mock.api, payload, settings);
  assert.equal(stats.added, 2);
  assert.equal(stats.errors.length, 0);

  // Author detected as node property and preferred user.property/Creator-WQv4-lVJ over stale plugin.property.*
  const medPage = Array.from(mock.pages.values()).find((p) => p.title === "Meditations");
  const marcusPage = Array.from(mock.pages.values()).find((p) => p.title === "Marcus Aurelius");
  assert.ok(medPage);
  assert.ok(marcusPage);
  assert.ok(marcusPage.tags.includes(3637)); // #Author tag ID
  assert.deepEqual(medPage.properties["user.property/Creator-WQv4-lVJ"], { "db/id": marcusPage.id });
  assert.equal(medPage.properties["plugin.property.some-other/Author"], undefined);

  // Pretagged Book was NOT re-tagged with #Book
  assert.equal(
    mock.addedTags.some((t) => t.blockUuid === existingBookPage.uuid && t.tagUuidOrId === "tag-book"),
    false
  );

  // Template "Reference Jots" heading was reused and its prompt bullet preserved
  const medTree = await mock.api.Editor.getPageBlocksTree(medPage.uuid);
  const jotsHeads = medTree.filter((b) => b.title === "Reference Jots");
  assert.equal(jotsHeads.length, 1);
  assert.equal(jotsHeads[0].children.some((c) => c.title === "Prompt: What is the core thesis?"), true);
  assert.equal(jotsHeads[0].children.some((c) => c.title === "Book IV — Control my mind."), true);
});

test("Renamed book page is updated in place without creating a second page", async () => {
  const mock = createStrictDbLogseqMock(makeAdLucemPreset());
  const settings = { syncSectionHeading: "Synced Highlights", entryLayout: "note-first" };

  const p1 = [
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:7", title: "Meditations" }),
      entries: [
        model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:NOTE:1", entryType: "NOTE", note: "First" })
      ]
    }
  ];
  await engine.syncPayloads(mock.api, p1, settings);

  // User renames page in Logseq
  const bookPage = Array.from(mock.pages.values()).find((p) => p.title === "Meditations");
  assert.ok(bookPage);
  bookPage.title = "Meditations (Aurelius)";
  bookPage["block/title"] = "Meditations (Aurelius)";
  bookPage.name = "meditations (aurelius)";

  const p2 = [
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:7", title: "Meditations" }),
      entries: [
        model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:NOTE:1", entryType: "NOTE", note: "First" }),
        model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:NOTE:2", entryType: "NOTE", note: "Second" })
      ]
    }
  ];
  const stats = await engine.syncPayloads(mock.api, p2, settings);
  assert.equal(stats.added, 1);
  assert.equal(stats.unchanged, 1);
  assert.equal(mock.pages.size, 1);
  assert.equal(stats.syncedBooks[0].pageName, "Meditations (Aurelius)");
});

test("Moved highlight block is found graph-wide without duplicating", async () => {
  const mock = createStrictDbLogseqMock(makeAdLucemPreset());
  const settings = { syncSectionHeading: "Synced Highlights", entryLayout: "note-first" };

  const p1 = [
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:7", title: "Meditations" }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:NOTE:99",
          entryType: "NOTE",
          note: "Moveable note",
          text: "Moveable quote"
        })
      ]
    }
  ];
  await engine.syncPayloads(mock.api, p1, settings);

  // Move the block to a different page
  const otherPage = mock.seedPage("Zettelkasten Inbox");
  const movedBlock = Array.from(mock.blocks.values()).find((b) => b.title === "Moveable note");
  assert.ok(movedBlock);
  movedBlock.pageId = otherPage.id;
  movedBlock.parentUuid = otherPage.uuid;

  const p2 = [
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:7", title: "Meditations" }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:NOTE:99",
          entryType: "NOTE",
          note: "Updated moveable note",
          text: "Moveable quote"
        })
      ]
    }
  ];
  const stats = await engine.syncPayloads(mock.api, p2, settings);
  assert.equal(stats.added, 0);
  assert.equal(stats.updated, 1);
  assert.equal(movedBlock.title, "Updated moveable note");
  const allMatching = Array.from(mock.blocks.values()).filter((b) => b.title.includes("moveable note"));
  assert.equal(allMatching.length, 1);
});

test("Child quote remote update and local-edit preservation with BlockUUIDTuple tree", async () => {
  const mock = createStrictDbLogseqMock(makeAdLucemPreset({ returnBlockUuidTuples: true }));
  const settings = { syncSectionHeading: "Synced Highlights", entryLayout: "note-first", updateEditedEntries: true };

  const v1 = [
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:7", title: "Meditations" }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:NOTE:1",
          entryType: "NOTE",
          note: "Note A",
          text: "Quote A v1"
        }),
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:NOTE:2",
          entryType: "NOTE",
          note: "Note B",
          text: "Quote B v1"
        })
      ]
    }
  ];
  await engine.syncPayloads(mock.api, v1, settings);

  // Locally edit child quote of NOTE:2 ONLY
  const childB = Array.from(mock.blocks.values()).find((b) => b.title === "> Quote B v1");
  assert.ok(childB);
  childB.title = "> Quote B locally annotated";
  childB.content = childB.title;

  const v2 = [
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:7", title: "Meditations" }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:NOTE:1",
          entryType: "NOTE",
          note: "Note A v2",
          text: "Quote A v2"
        }),
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:NOTE:2",
          entryType: "NOTE",
          note: "Note B v2",
          text: "Quote B v2"
        })
      ]
    }
  ];
  const stats = await engine.syncPayloads(mock.api, v2, settings);
  assert.equal(stats.updated, 2);

  const childA = Array.from(mock.blocks.values()).find((b) => b.title === "> Quote A v2");
  assert.ok(childA);
  // Child B's local edit must be preserved
  assert.equal(childB.title, "> Quote B locally annotated");
});

test("Remote note edit updates cleanly, trailing whitespace does not trigger skippedLocalEdit, real local edit is skipped", async () => {
  const mock = createStrictDbLogseqMock(makeAdLucemPreset());
  const settings = { syncSectionHeading: "Synced Highlights", entryLayout: "note-first", updateEditedEntries: true };

  const v1 = [
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:7", title: "Meditations" }),
      entries: [
        model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:NOTE:1", entryType: "NOTE", note: "Draft 1", text: "Q1" }),
        model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:NOTE:2", entryType: "NOTE", note: "Draft 2", text: "Q2" })
      ]
    }
  ];
  await engine.syncPayloads(mock.api, v1, settings);

  // Add ONLY trailing whitespace to NOTE:1 (should NOT trigger skippedLocalEdit)
  const blk1 = Array.from(mock.blocks.values()).find((b) => b.title === "Draft 1");
  blk1.title = "Draft 1   ";
  blk1.content = blk1.title;

  // Real local edit on NOTE:2
  const blk2 = Array.from(mock.blocks.values()).find((b) => b.title === "Draft 2");
  blk2.title = "Draft 2 + [[My Idea]]";
  blk2.content = blk2.title;

  const v2 = [
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:7", title: "Meditations" }),
      entries: [
        model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:NOTE:1", entryType: "NOTE", note: "Polished 1", text: "Q1" }),
        model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:NOTE:2", entryType: "NOTE", note: "Remote 2", text: "Q2" })
      ]
    }
  ];
  const stats = await engine.syncPayloads(mock.api, v2, settings);
  assert.equal(stats.updated, 1);
  assert.equal(stats.skippedLocalEdit, 1);
  assert.equal(blk1.title, "Polished 1");
  assert.equal(blk2.title, "Draft 2 + [[My Idea]]");
});

test("Duplicate detection emits warning when multiple entities share a syncId", async () => {
  const mock = createStrictDbLogseqMock(makeLegacyDemoPreset());
  const sidKey = "plugin.property.logseq-reading-sync/reading-sync-id";
  const ref1 = mock.seedRefEntity("grimmory:book:7");
  const ref2 = mock.seedRefEntity("grimmory:book:7");
  mock.seedPage("Book Copy 1", { properties: { [sidKey]: { "db/id": ref1.id } } });
  mock.seedPage("Book Copy 2", { properties: { [sidKey]: { "db/id": ref2.id } } });

  const bRef1 = mock.seedRefEntity("grimmory:NOTE:dup");
  const bRef2 = mock.seedRefEntity("grimmory:NOTE:dup");
  const otherPage = mock.seedPage("Other Page");
  mock.seedBlock(otherPage, otherPage.uuid, "Dup block 1", { properties: { [sidKey]: { "db/id": bRef1.id } } });
  mock.seedBlock(otherPage, otherPage.uuid, "Dup block 2", { properties: { [sidKey]: { "db/id": bRef2.id } } });

  const stats = await engine.syncPayloads(
    mock.api,
    [
      {
        book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:7", title: "Meditations" }),
        entries: [
          model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:NOTE:dup", entryType: "NOTE", note: "Dup" })
        ]
      }
    ],
    { syncSectionHeading: "Synced Highlights" }
  );

  assert.equal(stats.warnings.some((w) => /Duplicate pages \(2\)/.test(w)), true);
  assert.equal(stats.warnings.some((w) => /Duplicate blocks \(2\)/.test(w)), true);
});

test("Markdown graph full round-trip preserves user-added inline property and never duplicates", async () => {
  const md = createMarkdownLogseqMock();
  const settings = {
    bookTag: "Book",
    syncSectionHeading: "Synced Highlights",
    entryLayout: "note-first",
    processedProperty: "Processed?",
    updateEditedEntries: true
  };

  const v1 = [
    {
      book: model.normalizeBook({
        sourceId: "grimmory",
        externalBookId: "grimmory:book:7",
        title: "Meditations",
        authors: ["Marcus Aurelius"],
        year: "180"
      }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:NOTE:1",
          entryType: "NOTE",
          locator: "Book IV",
          note: "Initial note",
          text: "Initial quote"
        })
      ]
    }
  ];

  // 1. Insert
  const s1 = await engine.syncPayloads(md.api, v1, settings);
  assert.equal(s1.added, 1);
  const page = await md.api.Editor.getPage("Meditations");
  assert.equal(page.properties.author, "[[Marcus Aurelius]]");
  assert.equal(page.properties.year, "180");
  assert.equal(page.properties.readingSyncId, "grimmory:book:7");

  // 2. Re-sync -> 0 duplicates
  const s2 = await engine.syncPayloads(md.api, v1, settings);
  assert.equal(s2.added, 0);
  assert.equal(s2.unchanged, 1);

  // 3. Remote edit preserves Processed?:: false (initialized by plugin) AND user-added inline props
  const noteBlk = Array.from(md.blocks.values()).find((b) => b.content.includes("Initial note"));
  assert.ok(noteBlk);
  assert.match(noteBlk.content, /Processed\?:: false/);

  const v2 = [
    {
      book: v1[0].book,
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:NOTE:1",
          entryType: "NOTE",
          locator: "Book IV",
          note: "Updated remote note",
          text: "Initial quote"
        })
      ]
    }
  ];
  const s3 = await engine.syncPayloads(md.api, v2, settings);
  assert.equal(s3.updated, 1);
  assert.match(noteBlk.content, /Updated remote note/);
  assert.match(noteBlk.content, /Processed\?:: false/);

  // 4. Setting Processed?:: true freezes future remote updates
  noteBlk.content = noteBlk.content.replace("Processed?:: false", "Processed?:: true");
  noteBlk.title = noteBlk.content;
  const v3 = [
    {
      book: v1[0].book,
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:NOTE:1",
          entryType: "NOTE",
          locator: "Book IV",
          note: "Should NOT overwrite frozen block",
          text: "Initial quote"
        })
      ]
    }
  ];
  const s4 = await engine.syncPayloads(md.api, v3, settings);
  assert.equal(s4.updated, 0);
  assert.equal(s4.skippedLocalEdit, 1);
  assert.match(noteBlk.content, /Updated remote note/);
  assert.match(noteBlk.content, /Processed\?:: true/);
});

test("Zettelkasten features: quote-tag (#Quote + Location + Source), processedProperty freeze, groupByChapter, journal link, onlyEntriesWithNotes, colorTagMap", async () => {
  const mock = createStrictDbLogseqMock(
    makeAdLucemPreset({
      extraProperties: [
        {
          id: 5001, "db/id": 5001, uuid: "prop-location", title: "Location", "block/title": "Location",
          ident: "user.property/Location", "db/ident": ":user.property/Location",
          type: "property", "logseq.property/type": "string",
          "db/cardinality": "db.cardinality/one", "db/valueType": "db.type/string"
        },
        {
          id: 5002, "db/id": 5002, uuid: "prop-source", title: "Source", "block/title": "Source",
          ident: "user.property/Source", "db/ident": ":user.property/Source",
          type: "property", "logseq.property/type": "node",
          "db/cardinality": "db.cardinality/one", "db/valueType": "db.type/ref"
        },
        {
          id: 5003, "db/id": 5003, uuid: "prop-processed", title: "Processed?", "block/title": "Processed?",
          ident: "user.property/Processed", "db/ident": ":user.property/Processed",
          type: "property", "logseq.property/type": "checkbox",
          "db/cardinality": "db.cardinality/one", "db/valueType": "db.type/boolean"
        }
      ]
    })
  );

  const settings = {
    bookTag: "Book",
    syncSectionHeading: "Synced Highlights",
    entryLayout: "note-first",
    quoteStyle: "quote-tag",
    groupByChapter: true,
    linkNewHighlightsInJournal: true,
    onlyEntriesWithNotes: true,
    processedProperty: "Processed?",
    colorTagMap: "pink=Question",
    updateEditedEntries: true
  };

  const payload = [
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:7", title: "Meditations" }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:NOTE:1",
          entryType: "NOTE",
          locator: "Book IV",
          color: "pink",
          note: "Why does Marcus repeat this?",
          text: "The soul becomes dyed with the color of its thoughts."
        }),
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:HIGHLIGHT:2",
          entryType: "HIGHLIGHT",
          locator: "Book V",
          text: "Should be skipped because onlyEntriesWithNotes is true."
        })
      ]
    }
  ];

  const s1 = await engine.syncPayloads(mock.api, payload, settings);
  assert.equal(s1.added, 1);
  assert.equal(s1.errors.length, 0);

  // Filtered out bare highlight
  assert.equal(
    Array.from(mock.blocks.values()).some((b) => b.title.includes("Should be skipped")),
    false
  );

  // Grouped under chapter heading "Book IV", locator suppressed on parent note
  const chapterBlk = Array.from(mock.blocks.values()).find((b) => b.title === "Book IV");
  assert.ok(chapterBlk);
  const noteBlk = Array.from(mock.blocks.values()).find((b) => b.parentUuid === chapterBlk.uuid);
  assert.ok(noteBlk);
  assert.equal(noteBlk.title, "Why does Marcus repeat this?");
  assert.equal(noteBlk.properties["user.property/Processed"], false);
  // Color tag pink -> #Question (tag id 4002)
  assert.ok(noteBlk.tags.includes(4002));

  // Child quote uses #Quote (4001), no "> ", sets Location and Source
  const quoteBlk = Array.from(mock.blocks.values()).find((b) => b.parentUuid === noteBlk.uuid);
  assert.ok(quoteBlk);
  assert.equal(quoteBlk.title, "The soul becomes dyed with the color of its thoughts.");
  assert.ok(quoteBlk.tags.includes(4001));
  assert.equal(quoteBlk.properties["user.property/Location"], "Book IV");
  const bookPage = Array.from(mock.pages.values()).find((p) => p.title === "Meditations");
  assert.deepEqual(quoteBlk.properties["user.property/Source"], { "db/id": bookPage.id });

  // Journal link logged under grouped "Reading Sync" parent block
  assert.equal(mock.journalBlocks.length, 1);
  assert.equal(mock.journalBlocks[0].content, "Reading Sync");
  const journalChildren = Array.from(mock.blocks.values()).filter(
    (b) => b.parentUuid === mock.journalBlocks[0].uuid
  );
  assert.equal(journalChildren.length, 1);
  assert.equal(journalChildren[0].content, "[[Meditations]] (+1 note)");

  // Checking Processed? = true freezes updates
  noteBlk.properties["user.property/Processed"] = true;
  const s2 = await engine.syncPayloads(
    mock.api,
    [
      {
        book: payload[0].book,
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "grimmory:NOTE:1",
            entryType: "NOTE",
            locator: "Book IV",
            color: "pink",
            note: "New remote edit should be frozen",
            text: "The soul becomes dyed with the color of its thoughts."
          })
        ]
      }
    ],
    settings
  );
  assert.equal(s2.updated, 0);
  assert.equal(s2.skippedLocalEdit, 1);
  assert.equal(noteBlk.title, "Why does Marcus repeat this?");
});

test("Dry-run preview executes zero write calls and reports accurate schemaReport and counts", async () => {
  const mock = createStrictDbLogseqMock(makeAdLucemPreset());
  const payload = [
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:7", title: "Meditations" }),
      entries: [
        model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:NOTE:1", entryType: "NOTE", note: "One" }),
        model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:NOTE:2", entryType: "NOTE", note: "Two" })
      ]
    }
  ];

  const report = await engine.previewPayloads(mock.api, payload, {
    bookTag: "Book",
    authorProperty: "Author",
    yearProperty: "Year",
    urlProperty: "External URL",
    citationProperty: "Citation",
    statusProperty: "Status"
  });

  assert.equal(report.dryRun, true);
  assert.equal(report.added, 2);
  assert.equal(report.booksProcessed, 1);
  assert.equal(report.schemaReport.isDbGraph, true);
  assert.equal(report.schemaReport.matchedBookTag, true);
  assert.deepEqual(report.schemaReport.matchedProperties, ["Author", "Year", "External URL", "Citation", "Status"]);
  assert.equal(report.syncedBooks[0].pageExists, false);
  assert.equal(report.syncedBooks[0].added, 2);
  assert.equal(mock.writeCalls.length, 0);
});

test("Mid-sync shouldAbort stops cleanly before writing next entry", async () => {
  const mock = createStrictDbLogseqMock(makeAdLucemPreset());
  let writeCount = 0;
  const origInsert = mock.api.Editor.insertBlock;
  mock.api.Editor.insertBlock = async (...args) => {
    writeCount++;
    return origInsert(...args);
  };

  const payload = [
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:7", title: "Book 1" }),
      entries: [
        model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:HIGHLIGHT:1", entryType: "HIGHLIGHT", text: "Entry 1" }),
        model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:HIGHLIGHT:2", entryType: "HIGHLIGHT", text: "Entry 2" })
      ]
    },
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:8", title: "Book 2" }),
      entries: [
        model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:HIGHLIGHT:3", entryType: "HIGHLIGHT", text: "Entry 3" })
      ]
    }
  ];

  const stats = await engine.syncPayloads(
    mock.api,
    payload,
    { syncSectionHeading: "Synced Highlights" },
    { shouldAbort: () => writeCount >= 1 }
  );

  assert.equal(stats.aborted, true);
  assert.equal(stats.added, 1);
  assert.equal(mock.pages.size, 1);
  assert.equal(stats.warnings.some((w) => /cancelled|aborted/i.test(w)), true);
});

test("Legacy db.type/ref reading-sync-id with boolean processedProperty freezes cleanly using per-descriptor pull spec", async () => {
  const legacyPreset = makeLegacyDemoPreset();
  legacyPreset.properties.push({
    id: 6001,
    "db/id": 6001,
    uuid: "prop-processed-bool",
    title: "Processed?",
    "block/title": "Processed?",
    ident: "user.property/Processed",
    "db/ident": ":user.property/Processed",
    type: "property",
    "logseq.property/type": "checkbox",
    "db/cardinality": "db.cardinality/one",
    "db/valueType": "db.type/boolean"
  });
  const mock = createStrictDbLogseqMock(legacyPreset);

  const seenPullQueries = [];
  const origQuery = mock.api.DB.datascriptQuery;
  mock.api.DB.datascriptQuery = async (query, ...args) => {
    const q = String(query || "");
    if (q.includes("[?b :block/page ?pageId]")) {
      seenPullQueries.push(q);
      // Fail if a scalar boolean property is pulled with ref expansion syntax
      if (/\{:user\.property\/Processed\s+\[/.test(q)) {
        throw new Error("Strict DB mock: cannot ref-pull scalar boolean property :user.property/Processed");
      }
    }
    return origQuery(query, ...args);
  };

  const settings = {
    syncSectionHeading: "Synced Highlights",
    entryLayout: "note-first",
    processedProperty: "Processed?",
    updateEditedEntries: true
  };

  const v1 = [
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:42", title: "Enchiridion" }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:NOTE:42",
          entryType: "NOTE",
          note: "Initial stoic note",
          text: "Some things are in our control."
        })
      ]
    }
  ];

  const s1 = await engine.syncPayloads(mock.api, v1, settings);
  assert.equal(s1.added, 1);
  assert.equal(s1.errors.length, 0);

  const noteBlk = Array.from(mock.blocks.values()).find((b) => b.title === "Initial stoic note");
  assert.ok(noteBlk);
  assert.equal(noteBlk.properties["user.property/Processed"], false);
  // Flip Processed? to true -> future remote edits must be frozen
  noteBlk.properties["user.property/Processed"] = true;

  const v2 = [
    {
      book: v1[0].book,
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:NOTE:42",
          entryType: "NOTE",
          note: "Remote update should be frozen",
          text: "Some things are in our control."
        })
      ]
    }
  ];

  const s2 = await engine.syncPayloads(mock.api, v2, settings);
  assert.equal(s2.updated, 0);
  assert.equal(s2.skippedLocalEdit, 1);
  assert.equal(noteBlk.title, "Initial stoic note");
  assert.ok(seenPullQueries.length > 0);
  // Preferred pass pulls reading-sync-id as ref AND Processed? as scalar
  assert.match(seenPullQueries[0], /\{:plugin\.property\.logseq-reading-sync\/reading-sync-id \[:db\/id :block\/title\]\}/);
  assert.equal(/\{:user\.property\/Processed\s+\[/.test(seenPullQueries[0]), false);
  assert.match(seenPullQueries[0], /:user\.property\/Processed\b/);
});

test("createMissingMetadataProperties resolves space-containing 'External URL' with slugified ident 'external-url'", async () => {
  const mock = createStrictDbLogseqMock({ tags: [], properties: [] });
  let nextSlugId = 7000;

  mock.api.Editor.upsertProperty = async (key, schema) => {
    const cleanKey = stripColon(key);
    const slug = cleanKey.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const namespacedIdent = `plugin.property.${PLUGIN_ID}/${slug}`;
    const propType = (schema && schema.type) || "default";
    const valueType =
      propType === "string"
        ? "db.type/string"
        : propType === "checkbox"
          ? "db.type/boolean"
          : "db.type/ref";
    const created = {
      id: nextSlugId,
      "db/id": nextSlugId,
      uuid: `slug-prop-${nextSlugId}`,
      title: cleanKey,
      "block/title": cleanKey,
      ident: namespacedIdent,
      "db/ident": `:${namespacedIdent}`,
      type: "property",
      "logseq.property/type": propType,
      "db/cardinality": "db.cardinality/one",
      "db/valueType": valueType,
      "logseq.property/hide?": Boolean(schema && schema.hide)
    };
    nextSlugId++;
    mock.properties.push(created);
    mock.createdProps.push({ key, schema });
    return created.id;
  };

  const payload = [
    {
      book: model.normalizeBook({
        sourceId: "grimmory",
        externalBookId: "grimmory:book:99",
        title: "Slug Test Book",
        authors: ["Ada Lovelace"],
        externalUrl: "https://example.com/slug"
      }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:HIGHLIGHT:99",
          entryType: "HIGHLIGHT",
          text: "Slugified metadata should resolve cleanly."
        })
      ]
    }
  ];

  const stats = await engine.syncPayloads(mock.api, payload, {
    bookTag: "Book",
    createMissingMetadataProperties: true,
    processedProperty: "Needs Review"
  });

  assert.equal(stats.errors.length, 0);
  assert.deepEqual(stats.schemaReport.missingProperties, []);
  assert.ok(stats.schemaReport.matchedProperties.includes("External URL"));
  assert.ok(
    mock.attachedTagProps.some((a) => stripColon(a.propIdent) === `plugin.property.${PLUGIN_ID}/external-url`)
  );
  const bookPage = Array.from(mock.pages.values()).find((p) => p.title === "Slug Test Book");
  assert.ok(bookPage);
  assert.ok(bookPage.properties[`plugin.property.${PLUGIN_ID}/external-url`]);
});

test("shouldAbort firing inside ensureBookPage and right after delay(150) aborts with warning and zero errors", async () => {
  // Case A: abort fires inside ensureBookPage right after createPage (before addBlockTag/upsertBlockProperty)
  const mockA = createStrictDbLogseqMock(makeAdLucemPreset());
  let pageCreatedFlag = false;
  const origCreatePage = mockA.api.Editor.createPage;
  mockA.api.Editor.createPage = async (...args) => {
    const p = await origCreatePage(...args);
    pageCreatedFlag = true;
    return p;
  };

  const payload = [
    {
      book: model.normalizeBook({
        sourceId: "grimmory",
        externalBookId: "grimmory:book:abort-1",
        title: "Abort In Book Page",
        authors: ["Seneca"]
      }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:HIGHLIGHT:abort-1",
          entryType: "HIGHLIGHT",
          text: "Should never be inserted."
        })
      ]
    }
  ];

  const sA = await engine.syncPayloads(
    mockA.api,
    payload,
    { syncSectionHeading: "Synced Highlights" },
    { shouldAbort: () => pageCreatedFlag }
  );

  assert.equal(sA.aborted, true);
  assert.equal(sA.errors.length, 0);
  assert.equal(sA.warnings.some((w) => /cancelled|aborted/i.test(w)), true);
  assert.equal(sA.added, 0);
  assert.equal(mockA.addedTags.length, 0);
  assert.equal(mockA.blocks.size, 0);

  // Case B: abort fires during delay(150) after new book page gets empty tree
  let abortNow = false;
  const mockB = createStrictDbLogseqMock(makeAdLucemPreset());
  const origGetTree = mockB.api.Editor.getPageBlocksTree;
  mockB.api.Editor.getPageBlocksTree = async (uuid) => {
    const res = await origGetTree(uuid);
    // Flip abort flag when first empty tree triggers delay(150)
    if (res.length === 0) abortNow = true;
    return res;
  };

  const sB = await engine.syncPayloads(
    mockB.api,
    payload,
    { syncSectionHeading: "Synced Highlights" },
    { shouldAbort: () => abortNow }
  );

  assert.equal(sB.aborted, true);
  assert.equal(sB.errors.length, 0);
  assert.equal(sB.warnings.some((w) => /cancelled|aborted/i.test(w)), true);
  assert.equal(sB.added, 0);
  assert.equal(mockB.blocks.size, 0);
});

test("Same-page duplicate blocks with identical syncId emit a non-destructive warning", async () => {
  const mock = createStrictDbLogseqMock(makeLegacyDemoPreset());
  const sidKey = "plugin.property.logseq-reading-sync/reading-sync-id";
  const page = mock.seedPage("Meditations", { tags: [10] });
  const ref1 = mock.seedRefEntity("grimmory:NOTE:same-page-dup");
  const ref2 = mock.seedRefEntity("grimmory:NOTE:same-page-dup");
  mock.seedBlock(page, page.uuid, "Dup 1", { properties: { [sidKey]: { "db/id": ref1.id } } });
  mock.seedBlock(page, page.uuid, "Dup 2", { properties: { [sidKey]: { "db/id": ref2.id } } });

  const stats = await engine.syncPayloads(
    mock.api,
    [
      {
        book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:7", title: "Meditations" }),
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "grimmory:NOTE:same-page-dup",
            entryType: "NOTE",
            note: "Dup 1"
          })
        ]
      }
    ],
    { syncSectionHeading: "Synced Highlights" }
  );

  assert.equal(stats.errors.length, 0);
  assert.equal(stats.warnings.some((w) => /Duplicate blocks \(2\)/.test(w)), true);
  assert.equal(
    Array.from(mock.blocks.values()).filter((b) => b.title.startsWith("Dup ")).length,
    2
  );

  // Markdown same-page duplicate warning via indexBlocksRecursively
  const md = createMarkdownLogseqMock();
  const mdPage = await md.api.Editor.createPage("Md Dup Book", { tags: "Book" });
  await md.api.Editor.appendBlockInPage(
    mdPage.uuid,
    `First copy\nreading-sync-id:: md:NOTE:dup\nreading-sync-hash:: h1`
  );
  await md.api.Editor.appendBlockInPage(
    mdPage.uuid,
    `Second copy\nreading-sync-id:: md:NOTE:dup\nreading-sync-hash:: h1`
  );

  const mdStats = await engine.syncPayloads(
    md.api,
    [
      {
        book: model.normalizeBook({ sourceId: "md", externalBookId: "md:book:1", title: "Md Dup Book" }),
        entries: [
          model.normalizeEntry({ sourceId: "md", syncId: "md:NOTE:dup", entryType: "NOTE", note: "First copy" })
        ]
      }
    ],
    { syncSectionHeading: "Synced Highlights" }
  );

  assert.equal(mdStats.warnings.some((w) => /Duplicate blocks \(2\)/.test(w)), true);
  assert.equal(
    Array.from(md.blocks.values()).filter((b) => b.content.includes("reading-sync-id:: md:NOTE:dup")).length,
    2
  );
});

test("quoteStyle 'quote-tag' falls back to 'blockquote' with warning when #Quote is missing or on Markdown graph, and wraps Source for cardinality/many", async () => {
  // 1. DB graph missing #Quote tag
  const dbNoQuote = createStrictDbLogseqMock({
    tags: [
      { id: 10, "db/id": 10, uuid: "tag-book", title: "Book", "block/title": "Book", ident: "user.class/Book", "db/ident": ":user.class/Book" }
    ],
    properties: []
  });
  const payload = [
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:qt1", title: "Quote Fallback Book" }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:HIGHLIGHT:qt1",
          entryType: "HIGHLIGHT",
          locator: "Page 12",
          text: "Fallback quote text."
        })
      ]
    }
  ];

  const dbStats = await engine.syncPayloads(dbNoQuote.api, payload, {
    quoteStyle: "quote-tag",
    processedProperty: "Missing Processed?"
  });
  assert.equal(dbStats.added, 1);
  assert.equal(dbStats.warnings.some((w) => /quote-tag.*blockquote/i.test(w)), true);
  assert.equal(dbStats.schemaReport.missingProperties.includes("Missing Processed?"), true);
  assert.equal(dbStats.warnings.some((w) => /processedProperty.*Missing Processed\?/i.test(w)), true);
  const dbQuoteBlk = Array.from(dbNoQuote.blocks.values()).find((b) => b.title.includes("Fallback quote text."));
  assert.ok(dbQuoteBlk);
  assert.match(dbQuoteBlk.title, /^> Fallback quote text\./);
  assert.match(dbQuoteBlk.title, /Page 12/);

  // 2. Markdown graph with quoteStyle: "quote-tag" uses #Quote + location:: + source:: (no blockquote fallback)
  const md = createMarkdownLogseqMock();
  const mdStats = await engine.syncPayloads(md.api, payload, { quoteStyle: "quote-tag" });
  assert.equal(mdStats.added, 1);
  assert.equal(mdStats.warnings.some((w) => /quote-tag.*blockquote/i.test(w)), false);
  const mdQuoteBlk = Array.from(md.blocks.values()).find((b) => b.content.includes("Fallback quote text."));
  assert.ok(mdQuoteBlk);
  assert.equal(mdQuoteBlk.content.startsWith("> "), false);
  assert.match(mdQuoteBlk.content, /Fallback quote text\. #Quote/);
  assert.match(mdQuoteBlk.content, /^location:: Page 12$/m);
  assert.match(mdQuoteBlk.content, /^source:: \[\[Quote Fallback Book\]\]$/m);

  // 3. DB graph WITH #Quote and cardinality/many Source wraps [pageId]
  const dbManySource = createStrictDbLogseqMock(
    makeAdLucemPreset({
      extraProperties: [
        {
          id: 5010,
          "db/id": 5010,
          uuid: "prop-source-many",
          title: "Source",
          "block/title": "Source",
          ident: "user.property/SourceMany",
          "db/ident": ":user.property/SourceMany",
          type: "property",
          "logseq.property/type": "node",
          "db/cardinality": "db.cardinality/many",
          "db/valueType": "db.type/ref"
        }
      ]
    })
  );
  const manyStats = await engine.syncPayloads(dbManySource.api, payload, { quoteStyle: "quote-tag" });
  assert.equal(manyStats.added, 1);
  const bookPage = Array.from(dbManySource.pages.values()).find((p) => p.title === "Quote Fallback Book");
  const manyQuoteBlk = Array.from(dbManySource.blocks.values()).find((b) =>
    b.title.includes("Fallback quote text.")
  );
  assert.ok(manyQuoteBlk);
  // makeAdLucemPreset has no Location property, so locator stays visible outside quote text
  assert.equal(manyQuoteBlk.title, "Fallback quote text.\n— Page 12");
  assert.deepEqual(manyQuoteBlk.properties["user.property/SourceMany"], [{ "db/id": bookPage.id }]);
});

test("Markdown foreign inline properties and processedProperty toggling stay drift-free across remote edits", async () => {
  const md = createMarkdownLogseqMock();
  const baseBook = model.normalizeBook({
    sourceId: "grimmory",
    externalBookId: "grimmory:book:md-drift",
    title: "Drift Test"
  });

  // 1. Seed a block with matching rendered-hash and user-added foreign inline props
  const mdPage = await md.api.Editor.createPage("Drift Test", { "reading-sync-id": "grimmory:book:md-drift" });
  const section = await md.api.Editor.appendBlockInPage(mdPage.uuid, "Synced Highlights");
  const e1 = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "grimmory:NOTE:foreign",
    entryType: "NOTE",
    locator: "Ch 1",
    note: "Legacy note"
  });
  const exactLegacyRenderedHash = model.stableHash("Ch 1 — Legacy note\npriority:: high");
  const foreignInserted = await md.api.Editor.insertBlock(
    section.uuid,
    `Ch 1 — Legacy note\nid:: abc-123\npriority:: high\nreading-sync-id:: ${e1.syncId}\nreading-sync-hash:: old-hash\nreading-sync-rendered-hash:: ${exactLegacyRenderedHash}`,
    { sibling: false }
  );
  const foreignBlk = md.blocks.get(foreignInserted.uuid);

  // Remote edit preserves id:: abc-123 and priority:: high and stores post-preserve renderedHash
  const s1 = await engine.syncPayloads(
    md.api,
    [
      {
        book: baseBook,
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: e1.syncId,
            entryType: "NOTE",
            locator: "Ch 1",
            note: "Updated once"
          })
        ]
      }
    ],
    { syncSectionHeading: "Synced Highlights", updateEditedEntries: true }
  );
  assert.equal(s1.updated, 1);
  assert.match(foreignBlk.content, /Updated once/);
  assert.match(foreignBlk.content, /id:: abc-123/);
  assert.match(foreignBlk.content, /priority:: high/);

  // Second remote edit must NOT trigger skippedLocalEdit drift
  const s2 = await engine.syncPayloads(
    md.api,
    [
      {
        book: baseBook,
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: e1.syncId,
            entryType: "NOTE",
            locator: "Ch 1",
            note: "Updated twice"
          })
        ]
      }
    ],
    { syncSectionHeading: "Synced Highlights", updateEditedEntries: true }
  );
  assert.equal(s2.updated, 1);
  assert.equal(s2.skippedLocalEdit, 0);
  assert.match(foreignBlk.content, /Updated twice/);
  assert.match(foreignBlk.content, /id:: abc-123/);
  assert.match(foreignBlk.content, /priority:: high/);

  // 2. Toggle processedProperty ON -> OFF -> remote edits stay drift-free
  const eToggleId = "grimmory:NOTE:toggle";
  const t1 = await engine.syncPayloads(
    md.api,
    [
      {
        book: baseBook,
        entries: [
          model.normalizeEntry({ sourceId: "grimmory", syncId: eToggleId, entryType: "NOTE", note: "Toggle v1" })
        ]
      }
    ],
    { syncSectionHeading: "Synced Highlights", processedProperty: "Processed?", updateEditedEntries: true }
  );
  assert.equal(t1.added, 1);
  const toggleBlk = Array.from(md.blocks.values()).find((b) => b.content.includes("Toggle v1"));
  assert.ok(toggleBlk);
  assert.match(toggleBlk.content, /Processed\?:: false/);

  // Toggle processedProperty OFF + remote edit 1
  const t2 = await engine.syncPayloads(
    md.api,
    [
      {
        book: baseBook,
        entries: [
          model.normalizeEntry({ sourceId: "grimmory", syncId: eToggleId, entryType: "NOTE", note: "Toggle v2" })
        ]
      }
    ],
    { syncSectionHeading: "Synced Highlights", processedProperty: "", updateEditedEntries: true }
  );
  assert.equal(t2.updated, 1);
  assert.match(toggleBlk.content, /Processed\?:: false/);

  // Remote edit 2 with processedProperty still OFF must NOT drift into skippedLocalEdit
  const t3 = await engine.syncPayloads(
    md.api,
    [
      {
        book: baseBook,
        entries: [
          model.normalizeEntry({ sourceId: "grimmory", syncId: eToggleId, entryType: "NOTE", note: "Toggle v3" })
        ]
      }
    ],
    { syncSectionHeading: "Synced Highlights", processedProperty: "", updateEditedEntries: true }
  );
  assert.equal(t3.updated, 1);
  assert.equal(t3.skippedLocalEdit, 0);
  assert.match(toggleBlk.content, /Toggle v3/);
  assert.match(toggleBlk.content, /Processed\?:: false/);
});

test("groupByChapter groups Libby entries 'Ch 1 (12%)' and 'Ch 1 (45%)' under one 'Ch 1' block", async () => {
  const mock = createStrictDbLogseqMock(makeAdLucemPreset());
  const payload = [
    {
      book: model.normalizeBook({ sourceId: "libby", externalBookId: "libby:book:1", title: "Libby Book" }),
      entries: [
        model.normalizeEntry({
          sourceId: "libby",
          syncId: "libby:HIGHLIGHT:1",
          entryType: "HIGHLIGHT",
          locator: "Ch 1 (12%)",
          text: "First Libby highlight"
        }),
        model.normalizeEntry({
          sourceId: "libby",
          syncId: "libby:HIGHLIGHT:2",
          entryType: "HIGHLIGHT",
          locator: "Ch 1 (45%)",
          text: "Second Libby highlight"
        })
      ]
    }
  ];

  const stats = await engine.syncPayloads(mock.api, payload, {
    syncSectionHeading: "Synced Highlights",
    groupByChapter: true
  });

  assert.equal(stats.added, 2);
  assert.equal(stats.errors.length, 0);
  const ch1Blocks = Array.from(mock.blocks.values()).filter((b) => b.title === "Ch 1");
  assert.equal(ch1Blocks.length, 1);
  const children = Array.from(mock.blocks.values()).filter((b) => b.parentUuid === ch1Blocks[0].uuid);
  assert.equal(children.length, 2);
});

test("onlyEntriesWithNotes skips creating empty #Book and #Author pages", async () => {
  const mock = createStrictDbLogseqMock(makeAdLucemPreset());
  const payload = [
    {
      book: model.normalizeBook({
        sourceId: "grimmory",
        externalBookId: "grimmory:book:empty",
        title: "Highlights Only Book",
        authors: ["Silent Author"]
      }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:HIGHLIGHT:only-1",
          entryType: "HIGHLIGHT",
          text: "No note attached."
        })
      ]
    }
  ];

  const stats = await engine.syncPayloads(mock.api, payload, {
    bookTag: "Book",
    onlyEntriesWithNotes: true
  });

  assert.equal(stats.errors.length, 0);
  assert.equal(stats.added, 0);
  assert.equal(stats.booksProcessed, 0);
  assert.equal(mock.pages.size, 0);
  assert.equal(mock.blocks.size, 0);
});

// ---------------------------------------------------------------------------
// Wave 1 Tests: Markdown parity, safety invariants, naming, security
// ---------------------------------------------------------------------------

test("Markdown renamed book page lookup via camelCase readingSyncId, pre-block metadata writes, and moved-block lookup", async () => {
  const md = createMarkdownLogseqMock();
  const settings = {
    bookTag: "Book Club",
    syncSectionHeading: "Synced Highlights",
    entryLayout: "note-first",
    updateEditedEntries: true
  };

  // Pre-create an existing Markdown page with NO reading-sync-id and NO Author, tagged [[Book Club]]
  const existing = await md.api.Editor.createPage("Meditations", { tags: "[[Book Club]]" });
  const preBlock = Array.from(md.blocks.values()).find((b) => b.parentUuid === existing.uuid && b["preBlock?"]);
  assert.ok(preBlock);

  const v1 = [
    {
      book: model.normalizeBook({
        sourceId: "grimmory",
        externalBookId: "grimmory:book:md-rename",
        title: "Meditations",
        authors: ["Marcus Aurelius"],
        year: "180",
        externalUrl: "https://books.example.com/meditations"
      }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:NOTE:md-move",
          entryType: "NOTE",
          note: "Moveable MD note",
          text: "Moveable MD quote"
        })
      ]
    }
  ];

  const s1 = await engine.syncPayloads(md.api, v1, settings);
  assert.equal(s1.added, 1);
  assert.equal(s1.errors.length, 0);

  // Writes targeted the pre-block UUID, NEVER page.uuid
  assert.ok(md.propWrites.length > 0);
  assert.equal(
    md.propWrites.every((w) => w.uuid === preBlock.uuid),
    true
  );

  // Verify camelCase keys stored on page.properties
  const afterS1 = await md.api.Editor.getPage(existing.uuid);
  assert.equal(afterS1.properties.readingSyncId, "grimmory:book:md-rename");
  assert.equal(afterS1.properties.externalUrl, "https://books.example.com/meditations");

  // Rename the Markdown page
  const rawPage = md.pages.get(existing.uuid);
  rawPage.title = "Meditations (Renamed)";
  rawPage.name = "meditations (renamed)";

  // Move the highlight block to another Markdown page
  const inbox = await md.api.Editor.createPage("Inbox");
  const movedBlk = Array.from(md.blocks.values()).find((b) => b.content.includes("Moveable MD note"));
  assert.ok(movedBlk);
  movedBlk.parentUuid = inbox.uuid;

  const v2 = [
    {
      book: v1[0].book,
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:NOTE:md-move",
          entryType: "NOTE",
          note: "Updated moveable MD note",
          text: "Moveable MD quote"
        })
      ]
    }
  ];

  const s2 = await engine.syncPayloads(md.api, v2, settings);
  assert.equal(s2.added, 0);
  assert.equal(s2.updated, 1);
  assert.equal(s2.syncedBooks[0].pageName, "Meditations (Renamed)");
  assert.match(movedBlk.content, /Updated moveable MD note/);
  // Total non-inbox pages must still be 1 (no duplicate book page created)
  assert.equal(md.pages.size, 2);
});

test("Fail-closed on missing storedRenderedHash for both parent and child blocks", async () => {
  const md = createMarkdownLogseqMock();
  const page = await md.api.Editor.createPage("Fail Closed Book", {
    "reading-sync-id": "grimmory:book:fc1",
    tags: "Book"
  });
  const section = await md.api.Editor.appendBlockInPage(page.uuid, "Synced Highlights");

  // Parent missing reading-sync-rendered-hash (has contentHash -> NOT uncommitted)
  const parentBlk = await md.api.Editor.insertBlock(
    section.uuid,
    "User edited parent note\nreading-sync-id:: grimmory:NOTE:fc-parent\nreading-sync-hash:: old-hash",
    { sibling: false }
  );

  // Parent WITH valid renderedHash, but child missing renderedHash
  const parent2Text = "Note with child";
  const parent2Hash = model.stableHash(parent2Text);
  const parent2Blk = await md.api.Editor.insertBlock(
    section.uuid,
    `${parent2Text}\nreading-sync-id:: grimmory:NOTE:fc-child\nreading-sync-hash:: old-hash-2\nreading-sync-rendered-hash:: ${parent2Hash}`,
    { sibling: false }
  );
  const childBlk = await md.api.Editor.insertBlock(
    parent2Blk.uuid,
    "> User edited child quote\nreading-sync-role:: synced-child",
    { sibling: false }
  );

  const stats = await engine.syncPayloads(
    md.api,
    [
      {
        book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:fc1", title: "Fail Closed Book" }),
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "grimmory:NOTE:fc-parent",
            entryType: "NOTE",
            note: "Remote overwrite attempt"
          }),
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "grimmory:NOTE:fc-child",
            entryType: "NOTE",
            note: "Updated parent 2",
            text: "Remote child overwrite attempt"
          })
        ]
      }
    ],
    { syncSectionHeading: "Synced Highlights", updateEditedEntries: true }
  );

  // Parent 1 skipped, child of parent 2 skipped (parent 2 itself updated)
  assert.equal(stats.skippedLocalEdit, 2);
  assert.equal(stats.updated, 1);
  assert.match(md.blocks.get(parentBlk.uuid).content, /User edited parent note/);
  assert.match(md.blocks.get(childBlk.uuid).content, /User edited child quote/);
  assert.equal(
    stats.warnings.some((w) =>
      /Skipped updating a note in "Fail Closed Book".*Left it untouched to be safe\./i.test(w)
    ),
    true
  );
  assert.equal(
    stats.warnings.some((w) =>
      /Skipped updating a quote in "Fail Closed Book".*Left it untouched to be safe\./i.test(w)
    ),
    true
  );
});

test("Mid-insert abort writes syncId first, contentHash last, and heals cleanly on retry without duplicating", async () => {
  const mock = createStrictDbLogseqMock(makeAdLucemPreset());
  const propOrder = [];
  let abortNow = false;
  const origUpsert = mock.api.Editor.upsertBlockProperty;
  mock.api.Editor.upsertBlockProperty = async (uuid, key, value, options) => {
    const cleanKey = stripColon(key);
    propOrder.push(cleanKey);
    const res = await origUpsert(uuid, key, value, options);
    // Abort immediately after writing reading-sync-id on the highlight block (before contentHash!)
    if (cleanKey.endsWith("reading-sync-id") && String(value) === "grimmory:NOTE:heal-1") {
      abortNow = true;
    }
    return res;
  };

  const payload = [
    {
      book: model.normalizeBook({
        sourceId: "grimmory",
        externalBookId: "grimmory:book:heal",
        title: "Heal Book"
      }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:NOTE:heal-1",
          entryType: "NOTE",
          note: "Resilient note",
          text: "Resilient quote"
        })
      ]
    }
  ];

  const s1 = await engine.syncPayloads(
    mock.api,
    payload,
    { syncSectionHeading: "Synced Highlights", entryLayout: "note-first" },
    { shouldAbort: () => abortNow }
  );
  assert.equal(s1.aborted, true);
  assert.equal(s1.errors.length, 0);

  // Confirm syncId was written and contentHash was NOT yet written
  const partialBlk = Array.from(mock.blocks.values()).find((b) => b.title === "Resilient note");
  assert.ok(partialBlk);
  assert.equal(
    partialBlk.properties[`plugin.property.${PLUGIN_ID}/reading-sync-id`],
    "grimmory:NOTE:heal-1"
  );
  assert.equal(
    partialBlk.properties[`plugin.property.${PLUGIN_ID}/reading-sync-hash`],
    undefined
  );

  // Retry without abort -> must heal in place (0 added, 1 updated, child created, contentHash written LAST)
  propOrder.length = 0;
  const s2 = await engine.syncPayloads(mock.api, payload, {
    syncSectionHeading: "Synced Highlights",
    entryLayout: "note-first"
  });
  assert.equal(s2.aborted, false);
  assert.equal(s2.added, 0);
  assert.equal(s2.updated, 1);
  assert.equal(s2.errors.length, 0);
  assert.equal(
    Array.from(mock.blocks.values()).filter((b) => b.title === "Resilient note").length,
    1
  );
  assert.equal(
    Array.from(mock.blocks.values()).filter((b) => b.title === "> Resilient quote").length,
    1
  );
  const hashWriteIdx = propOrder.findIndex((k) => k.endsWith("reading-sync-hash"));
  assert.equal(hashWriteIdx, propOrder.length - 1);

  // Third sync is cleanly unchanged
  const s3 = await engine.syncPayloads(mock.api, payload, {
    syncSectionHeading: "Synced Highlights",
    entryLayout: "note-first"
  });
  assert.equal(s3.added, 0);
  assert.equal(s3.updated, 0);
  assert.equal(s3.unchanged, 1);
});

test("shouldAbort firing inside resolveSchema stops before creating tags or metadata properties", async () => {
  const mock = createStrictDbLogseqMock({ tags: [], properties: [] });
  let abortNow = false;
  const origUpsertProp = mock.api.Editor.upsertProperty;
  mock.api.Editor.upsertProperty = async (...args) => {
    const res = await origUpsertProp(...args);
    if (args[0] === "reading-sync-id") {
      abortNow = true;
    }
    return res;
  };

  const stats = await engine.syncPayloads(
    mock.api,
    [
      {
        book: model.normalizeBook({
          sourceId: "grimmory",
          externalBookId: "grimmory:book:schema-abort",
          title: "Schema Abort"
        }),
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "grimmory:HIGHLIGHT:sa1",
            entryType: "HIGHLIGHT",
            text: "Never inserted"
          })
        ]
      }
    ],
    { bookTag: "Book", createMissingMetadataProperties: true },
    { shouldAbort: () => abortNow }
  );

  assert.equal(stats.aborted, true);
  assert.equal(stats.errors.length, 0);
  assert.equal(mock.createdProps.length, 1);
  assert.equal(mock.createdTags.length, 0);
  assert.equal(mock.pages.size, 0);
});

test("insertAt 'top' preserves natural reading order [H1, H2, H3] and uses prependBlockInPage at page root", async () => {
  // 1. Inside a section heading
  const mock = createStrictDbLogseqMock(makeAdLucemPreset());
  const book = model.normalizeBook({
    sourceId: "grimmory",
    externalBookId: "grimmory:book:top1",
    title: "Top Order Book"
  });
  await engine.syncPayloads(
    mock.api,
    [
      {
        book,
        entries: [
          model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:NOTE:old", entryType: "NOTE", note: "Old" })
        ]
      }
    ],
    { syncSectionHeading: "Synced Highlights", insertAt: "bottom" }
  );

  await engine.syncPayloads(
    mock.api,
    [
      {
        book,
        entries: [
          model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:NOTE:h1", entryType: "NOTE", note: "H1" }),
          model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:NOTE:h2", entryType: "NOTE", note: "H2" }),
          model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:NOTE:h3", entryType: "NOTE", note: "H3" })
        ]
      }
    ],
    { syncSectionHeading: "Synced Highlights", insertAt: "top" }
  );

  const page = Array.from(mock.pages.values()).find((p) => p.title === "Top Order Book");
  const tree = await mock.api.Editor.getPageBlocksTree(page.uuid);
  const section = tree.find((b) => b.title === "Synced Highlights");
  assert.deepEqual(
    section.children.map((c) => c.title),
    ["H1", "H2", "H3", "Old"]
  );

  // 2. At page root (empty syncSectionHeading) -> must call prependBlockInPage
  const rootMock = createStrictDbLogseqMock(makeAdLucemPreset());
  await engine.syncPayloads(
    rootMock.api,
    [
      {
        book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:root", title: "Root Top" }),
        entries: [
          model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:NOTE:r1", entryType: "NOTE", note: "R1" }),
          model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:NOTE:r2", entryType: "NOTE", note: "R2" })
        ]
      }
    ],
    { syncSectionHeading: "", insertAt: "top" }
  );
  const rootPage = Array.from(rootMock.pages.values()).find((p) => p.title === "Root Top");
  const rootTree = await rootMock.api.Editor.getPageBlocksTree(rootPage.uuid);
  assert.deepEqual(
    rootTree.map((b) => b.title),
    ["R1", "R2"]
  );
  assert.equal(
    rootMock.writeCalls.some((c) => c.method === "prependBlockInPage"),
    true
  );
});

test("Same-title books in one batch disambiguate BOTH cleanly without merging", async () => {
  const mock = createStrictDbLogseqMock(makeAdLucemPreset());
  const payload = [
    {
      book: model.normalizeBook({
        sourceId: "grimmory",
        externalBookId: "grimmory:book:fhte-1",
        title: "From Here to Eternity",
        authors: ["James Jones"],
        year: "1951"
      }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:HIGHLIGHT:fhte-1",
          entryType: "HIGHLIGHT",
          text: "World War II novel."
        })
      ]
    },
    {
      book: model.normalizeBook({
        sourceId: "grimmory",
        externalBookId: "grimmory:book:fhte-2",
        title: "From Here to Eternity",
        authors: ["Caitlin Doughty"],
        year: "2017"
      }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:HIGHLIGHT:fhte-2",
          entryType: "HIGHLIGHT",
          text: "Death customs around the world."
        })
      ]
    }
  ];

  const stats = await engine.syncPayloads(mock.api, payload, { syncSectionHeading: "Synced Highlights" });
  assert.equal(stats.booksProcessed, 2);
  assert.equal(stats.added, 2);
  assert.equal(stats.syncedBooks[0].pageName, "From Here to Eternity (James Jones)");
  assert.equal(stats.syncedBooks[0].disambiguated, true);
  assert.equal(stats.syncedBooks[0].pageCollision, "same-title");
  assert.equal(stats.syncedBooks[1].pageName, "From Here to Eternity (Caitlin Doughty)");
  assert.equal(stats.syncedBooks[1].disambiguated, true);
  assert.equal(stats.syncedBooks[1].pageCollision, "same-title");

  // Re-sync merges into their respective disambiguated pages with zero duplicates
  const s2 = await engine.syncPayloads(mock.api, payload, { syncSectionHeading: "Synced Highlights" });
  assert.equal(s2.added, 0);
  assert.equal(s2.unchanged, 2);
});

test("Concept page [[Flow]] collision respects disambiguate, namespace, and attach policies", async () => {
  const payload = [
    {
      book: model.normalizeBook({
        sourceId: "grimmory",
        externalBookId: "grimmory:book:flow",
        title: "Flow",
        authors: ["Mihaly Csikszentmihalyi"],
        year: "1990"
      }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:HIGHLIGHT:flow-1",
          entryType: "HIGHLIGHT",
          text: "Optimal experience."
        })
      ]
    }
  ];

  // 1. disambiguate (default) -> Flow (Book)
  const md1 = createMarkdownLogseqMock();
  await md1.api.Editor.createPage("Flow");
  const s1 = await engine.syncPayloads(md1.api, payload, {
    pageTitleCollisionPolicy: "disambiguate",
    collisionSuffix: "Book"
  });
  assert.equal(s1.syncedBooks[0].pageName, "Flow (Book)");
  assert.equal(s1.syncedBooks[0].disambiguated, true);
  assert.equal(s1.syncedBooks[0].pageCollision, "concept-page");

  // 2. namespace -> Books/Flow
  const md2 = createMarkdownLogseqMock();
  await md2.api.Editor.createPage("Flow");
  const s2 = await engine.syncPayloads(md2.api, payload, {
    pageTitleCollisionPolicy: "namespace"
  });
  assert.equal(s2.syncedBooks[0].pageName, "Books/Flow");
  assert.equal(s2.syncedBooks[0].disambiguated, true);
  assert.equal(s2.syncedBooks[0].pageCollision, "concept-page");

  // 3. attach -> reuses [[Flow]] and attaches Book tag
  const md3 = createMarkdownLogseqMock();
  const concept = await md3.api.Editor.createPage("Flow");
  const s3 = await engine.syncPayloads(md3.api, payload, {
    pageTitleCollisionPolicy: "attach",
    bookTag: "Book"
  });
  assert.equal(s3.syncedBooks[0].pageName, "Flow");
  assert.equal(s3.syncedBooks[0].pageCollision, "concept-page");
  const updatedConcept = await md3.api.Editor.getPage(concept.uuid);
  assert.equal(updatedConcept.properties.tags, "Book");
});

test("Security: color 'toString' prototype safety and literal reading-sync-rendered-hash:: inside quote body", async () => {
  const md = createMarkdownLogseqMock();
  const payloadV1 = [
    {
      book: model.normalizeBook({
        sourceId: "grimmory",
        externalBookId: "grimmory:book:sec",
        title: "Security/Safety [[Test]]"
      }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:HIGHLIGHT:sec-1",
          entryType: "HIGHLIGHT",
          color: "toString",
          text: "First line\nreading-sync-rendered-hash:: fake-inside-quote"
        })
      ]
    }
  ];

  const s1 = await engine.syncPayloads(md.api, payloadV1, {
    bookPageTitleTemplate: "Books/{{title}}",
    colorTagMap: "yellow=Important",
    updateEditedEntries: true
  });
  assert.equal(s1.added, 1);
  assert.equal(s1.errors.length, 0);
  // Template literal "/" preserved, "/" and "[[" "]]" inside book title sanitized
  assert.equal(s1.syncedBooks[0].pageName, "Books/Security - Safety Test");

  const blk = Array.from(md.blocks.values()).find((b) => b.content.includes("fake-inside-quote"));
  assert.ok(blk);
  // Must NOT append #function toString() { ... }
  assert.equal(blk.content.includes("[native code]"), false);

  // Remote edit must leave the literal quote text untouched and update ONLY the trailing tracking property
  const payloadV2 = [
    {
      book: payloadV1[0].book,
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:HIGHLIGHT:sec-1",
          entryType: "HIGHLIGHT",
          color: "constructor",
          text: "Updated line\nreading-sync-rendered-hash:: fake-inside-quote"
        })
      ]
    }
  ];
  const s2 = await engine.syncPayloads(md.api, payloadV2, {
    bookPageTitleTemplate: "Books/{{title}}",
    colorTagMap: "yellow=Important",
    updateEditedEntries: true
  });
  assert.equal(s2.updated, 1);
  assert.match(blk.content, /^> reading-sync-rendered-hash:: fake-inside-quote$/m);
  assert.equal(blk.content.includes("[native code]"), false);
  const hashLines = blk.content.split("\n").filter((l) => l.startsWith("reading-sync-rendered-hash::"));
  assert.equal(hashLines.length, 1);
});

test("Remote note add/remove transitions: note->highlight clears unedited child quote, highlight->note warns on quote-tag", async () => {
  // 1. Note -> bare highlight (remote note deleted): unedited child cleared so no duplicate quote remains
  const mock = createStrictDbLogseqMock(makeAdLucemPreset());
  const book = model.normalizeBook({
    sourceId: "grimmory",
    externalBookId: "grimmory:book:trans",
    title: "Transition Book"
  });
  const settings = {
    syncSectionHeading: "Synced Highlights",
    entryLayout: "note-first",
    quoteStyle: "quote-tag",
    updateEditedEntries: true
  };

  await engine.syncPayloads(
    mock.api,
    [
      {
        book,
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "grimmory:NOTE:t1",
            entryType: "NOTE",
            note: "Initial note",
            text: "Shared quote text"
          }),
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "grimmory:HIGHLIGHT:t2",
            entryType: "HIGHLIGHT",
            text: "Bare highlight becoming note"
          })
        ]
      }
    ],
    settings
  );

  // Remote edit: remove note on t1, add note on t2
  const s2 = await engine.syncPayloads(
    mock.api,
    [
      {
        book,
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "grimmory:NOTE:t1",
            entryType: "HIGHLIGHT",
            note: "",
            text: "Shared quote text"
          }),
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "grimmory:HIGHLIGHT:t2",
            entryType: "NOTE",
            note: "Added note remotely",
            text: "Bare highlight becoming note"
          })
        ]
      }
    ],
    settings
  );

  assert.equal(s2.updated, 2);
  // t1 should no longer have duplicate "Shared quote text" on both parent and child
  const quoteMatches = Array.from(mock.blocks.values()).filter((b) => b.title === "Shared quote text");
  assert.equal(quoteMatches.length, 1);
  assert.equal(
    s2.warnings.some((w) => /A note was removed in your reader for "Transition Book".*cleared the duplicate quote/i.test(w)),
    true
  );

  // t2 transitioned from bare #Quote highlight to note+child -> child quote created & warning emitted
  const t2Child = Array.from(mock.blocks.values()).find((b) => b.title === "Bare highlight becoming note");
  assert.ok(t2Child);
  assert.ok(t2Child.tags.includes(4001));
  assert.equal(
    s2.warnings.some((w) => /A highlight in "Transition Book" now has a note attached.*#Quote tag/i.test(w)),
    true
  );
});

test("MD moved-block lookup uses logseq.DB.datascriptQuery (never Editor.datascriptQuery) and skips pre-blocks", async () => {
  const md = createMarkdownLogseqMock();
  assert.equal(md.api.Editor.datascriptQuery, undefined);

  let dbQueryCalls = 0;
  let editorQueryCalled = false;
  md.api.Editor.datascriptQuery = async () => {
    editorQueryCalled = true;
    throw new Error("Editor.datascriptQuery does not exist in Logseq LSPlugin API");
  };

  const book = model.normalizeBook({
    sourceId: "grimmory",
    externalBookId: "grimmory:book:md-move",
    title: "MD Move Book"
  });
  const entry = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "grimmory:NOTE:md-moved-1",
    entryType: "NOTE",
    note: "Moved block note"
  });

  await engine.syncPayloads(md.api, [{ book, entries: [entry] }], {
    syncSectionHeading: "Synced Highlights"
  });

  // Move the block to a different page
  const otherPage = await md.api.Editor.createPage("Other Notes");
  const movedBlk = Array.from(md.blocks.values()).find((b) => b.content.includes("Moved block note"));
  assert.ok(movedBlk);
  movedBlk.parentUuid = otherPage.uuid;

  const origDbQuery = md.api.DB.datascriptQuery;
  md.api.DB.datascriptQuery = async (query, target) => {
    dbQueryCalls++;
    const hits = await origDbQuery(query, target);
    // Inject a pre-block hit ahead of real matches to verify engine filters it out
    return [
      [
        {
          "block/uuid": "fake-pre-uuid",
          "block/pre-block?": true,
          "block/content": "reading-sync-id:: grimmory:NOTE:md-moved-1",
          "block/properties": { "reading-sync-id": "grimmory:NOTE:md-moved-1" }
        }
      ],
      ...hits
    ];
  };

  const s2 = await engine.syncPayloads(md.api, [{ book, entries: [entry] }], {
    syncSectionHeading: "Synced Highlights"
  });
  assert.equal(editorQueryCalled, false);
  assert.ok(dbQueryCalls > 0);
  assert.equal(s2.added, 0);
  assert.equal(s2.unchanged, 1);
  assert.equal(s2.errors.length, 0);
});

test("authorsOverlap does not falsely merge same-title books sharing only a first name", async () => {
  const md = createMarkdownLogseqMock();
  // Seed existing book by James Smith
  const existing = await md.api.Editor.createPage("Shared Title", {
    tags: "Book",
    Author: "[[James Smith]]"
  });

  const bookDiff = model.normalizeBook({
    sourceId: "grimmory",
    externalBookId: "grimmory:book:jj",
    title: "Shared Title",
    authors: ["James Jones"]
  });
  const entryDiff = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "grimmory:NOTE:jj-1",
    entryType: "NOTE",
    note: "By James Jones"
  });

  const s1 = await engine.syncPayloads(md.api, [{ book: bookDiff, entries: [entryDiff] }], {});
  assert.equal(s1.syncedBooks[0].pageName, "Shared Title (James Jones)");
  assert.equal(s1.syncedBooks[0].disambiguated, true);
  assert.equal(s1.syncedBooks[0].pageCollision, "same-title");
  assert.notEqual(s1.syncedBooks[0].pageUuid, existing.uuid);

  // Initial + matching surname SHOULD match and reuse
  const bookInitial = model.normalizeBook({
    sourceId: "libby",
    externalBookId: "libby:book:j-smith",
    title: "Shared Title",
    authors: ["J. Smith"]
  });
  const entryInitial = model.normalizeEntry({
    sourceId: "libby",
    syncId: "libby:NOTE:js-1",
    entryType: "NOTE",
    note: "By J. Smith"
  });
  const s2 = await engine.syncPayloads(md.api, [{ book: bookInitial, entries: [entryInitial] }], {});
  assert.equal(s2.syncedBooks[0].pageUuid, existing.uuid);
  assert.equal(s2.syncedBooks[0].disambiguated, false);

  // Single-word author name requires exact normalized match
  const md2 = createMarkdownLogseqMock();
  await md2.api.Editor.createPage("Ethics", { tags: "Book", Author: "[[Aristotle]]" });
  const s3 = await engine.syncPayloads(
    md2.api,
    [
      {
        book: model.normalizeBook({
          sourceId: "grimmory",
          externalBookId: "grimmory:book:aristotle-jones",
          title: "Ethics",
          authors: ["Aristotle Jones"]
        }),
        entries: [
          model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:NOTE:aj-1", entryType: "NOTE", note: "Note" })
        ]
      }
    ],
    {}
  );
  assert.equal(s3.syncedBooks[0].pageName, "Ethics (Aristotle Jones)");
  assert.equal(s3.syncedBooks[0].disambiguated, true);
});

test("bookPageTitleTemplate with existing concept page creates [[Flow (Book)]] without double-suffixing", async () => {
  const md = createMarkdownLogseqMock();
  const concept = await md.api.Editor.createPage("Flow");

  const stats = await engine.syncPayloads(
    md.api,
    [
      {
        book: model.normalizeBook({
          sourceId: "grimmory",
          externalBookId: "grimmory:book:flow-tmpl",
          title: "Flow",
          authors: ["Mihaly Csikszentmihalyi"]
        }),
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "grimmory:HIGHLIGHT:flow-tmpl-1",
            entryType: "HIGHLIGHT",
            text: "Optimal experience."
          })
        ]
      }
    ],
    {
      bookPageTitleTemplate: "{{title}} (Book)",
      pageTitleCollisionPolicy: "disambiguate",
      collisionSuffix: "Book"
    }
  );

  assert.equal(stats.syncedBooks[0].pageName, "Flow (Book)");
  assert.equal(stats.syncedBooks[0].pageName.includes("(Book) (Book)"), false);
  const conceptAfter = await md.api.Editor.getPage(concept.uuid);
  assert.equal(conceptAfter.properties.tags, undefined);
  assert.equal(conceptAfter.properties.readingSyncId, undefined);
});

test("MD insertAt: top with empty syncSectionHeading inserts AFTER pre-block keeping page properties first", async () => {
  const md = createMarkdownLogseqMock();
  const book = model.normalizeBook({
    sourceId: "grimmory",
    externalBookId: "grimmory:book:md-top",
    title: "MD Top Book",
    authors: ["Jane Doe"]
  });

  await engine.syncPayloads(
    md.api,
    [
      {
        book,
        entries: [
          model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:NOTE:old", entryType: "NOTE", note: "Old" })
        ]
      }
    ],
    { syncSectionHeading: "", insertAt: "bottom" }
  );

  await engine.syncPayloads(
    md.api,
    [
      {
        book,
        entries: [
          model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:NOTE:h1", entryType: "NOTE", note: "H1" }),
          model.normalizeEntry({ sourceId: "grimmory", syncId: "grimmory:NOTE:h2", entryType: "NOTE", note: "H2" })
        ]
      }
    ],
    { syncSectionHeading: "", insertAt: "top" }
  );

  const page = Array.from(md.pages.values()).find((p) => p.title === "MD Top Book");
  const tree = await md.api.Editor.getPageBlocksTree(page.uuid);
  assert.equal(tree[0]["preBlock?"], true);
  assert.equal(
    tree.slice(1).map((b) => b.content.split("\n")[0]).join(","),
    "H1,H2,Old"
  );
});

test("DB note -> highlight transition under quote-tag adds #Quote, Location, and Source to parent", async () => {
  const mock = createStrictDbLogseqMock(
    makeAdLucemPreset({
      extraProperties: [
        {
          id: 4100,
          "db/id": 4100,
          uuid: "prop-location",
          title: "Location",
          "block/title": "Location",
          ident: "user.property/Location",
          "db/ident": ":user.property/Location",
          type: "property",
          "logseq.property/type": "string",
          "db/cardinality": "db.cardinality/one",
          "db/valueType": "db.type/string"
        },
        {
          id: 4101,
          "db/id": 4101,
          uuid: "prop-source",
          title: "Source",
          "block/title": "Source",
          ident: "user.property/Source",
          "db/ident": ":user.property/Source",
          type: "property",
          "logseq.property/type": "node",
          "db/cardinality": "db.cardinality/one",
          "db/valueType": "db.type/ref"
        }
      ]
    })
  );

  const book = model.normalizeBook({
    sourceId: "grimmory",
    externalBookId: "grimmory:book:qt-trans",
    title: "Quote Transition Book"
  });
  const settings = {
    syncSectionHeading: "Synced Highlights",
    entryLayout: "note-first",
    quoteStyle: "quote-tag",
    updateEditedEntries: true
  };

  await engine.syncPayloads(
    mock.api,
    [
      {
        book,
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "grimmory:NOTE:qt1",
            entryType: "NOTE",
            note: "Temporary note",
            text: "Promoted quote body",
            locator: "Ch 3"
          })
        ]
      }
    ],
    settings
  );

  const s2 = await engine.syncPayloads(
    mock.api,
    [
      {
        book,
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "grimmory:NOTE:qt1",
            entryType: "HIGHLIGHT",
            note: "",
            text: "Promoted quote body",
            locator: "Ch 3"
          })
        ]
      }
    ],
    settings
  );

  assert.equal(s2.updated, 1);
  const page = Array.from(mock.pages.values()).find((p) => p.title === "Quote Transition Book");
  const parentBlk = Array.from(mock.blocks.values()).find((b) => b.title === "Promoted quote body");
  assert.ok(parentBlk);
  assert.equal(parentBlk.tags.includes(4001), true);
  assert.equal(parentBlk.properties["user.property/Location"], "Ch 3");
  assert.deepEqual(parentBlk.properties["user.property/Source"], { "db/id": page.id });
});

test("Cross-source DB ISBN matching unifies hyphenated and compact ISBNs", async () => {
  const mock = createStrictDbLogseqMock(
    makeAdLucemPreset({
      extraProperties: [
        {
          id: 4200,
          "db/id": 4200,
          uuid: "prop-isbn",
          title: "ISBN",
          "block/title": "ISBN",
          ident: "user.property/ISBN",
          "db/ident": ":user.property/ISBN",
          type: "property",
          "logseq.property/type": "string",
          "db/cardinality": "db.cardinality/one",
          "db/valueType": "db.type/string"
        }
      ]
    })
  );

  // Source 1 creates the book with hyphenated ISBN
  const s1 = await engine.syncPayloads(
    mock.api,
    [
      {
        book: model.normalizeBook({
          sourceId: "grimmory",
          externalBookId: "grimmory:book:atomic-1",
          title: "Atomic Habits",
          isbn: "978-0-7352-1129-2"
        }),
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "grimmory:HIGHLIGHT:ah-1",
            entryType: "HIGHLIGHT",
            text: "Habits compound."
          })
        ]
      }
    ],
    { syncSectionHeading: "Synced Highlights" }
  );

  const page1 = Array.from(mock.pages.values()).find((p) => p.title === "Atomic Habits");
  assert.ok(page1);
  assert.equal(page1.properties["user.property/ISBN"], "978-0-7352-1129-2");
  assert.equal(s1.schemaReport.matchedProperties.includes("ISBN"), true);

  // Source 2 has compact ISBN and slightly different title -> MUST unify onto same DB page!
  const s2 = await engine.syncPayloads(
    mock.api,
    [
      {
        book: model.normalizeBook({
          sourceId: "libby",
          externalBookId: "libby:book:atomic-2",
          title: "Atomic Habits: An Easy & Proven Way",
          isbn: "9780735211292"
        }),
        entries: [
          model.normalizeEntry({
            sourceId: "libby",
            syncId: "libby:HIGHLIGHT:ah-2",
            entryType: "HIGHLIGHT",
            text: "Systems beat goals."
          })
        ]
      }
    ],
    { syncSectionHeading: "Synced Highlights" }
  );

  assert.equal(s2.syncedBooks[0].pageUuid, page1.uuid);
  assert.equal(s2.syncedBooks[0].pageExists, true);
  assert.equal(s2.added, 1);
  assert.equal(
    Array.from(mock.pages.values()).filter((p) => p.title.includes("Atomic Habits")).length,
    1
  );
});

test("Wave 2: configurable quoteTag/locationProperty/sourceProperty, schemaReport fields, and missingColorTags warning in dry-run", async () => {
  const mock = createStrictDbLogseqMock({
    tags: [
      { id: 100, "db/id": 100, uuid: "tag-book", title: "Book", "block/title": "Book", ident: "user.class/Book", "db/ident": ":user.class/Book" },
      { id: 101, "db/id": 101, uuid: "tag-excerpt", title: "Excerpt", "block/title": "Excerpt", ident: "user.class/Excerpt", "db/ident": ":user.class/Excerpt" }
    ],
    properties: [
      {
        id: 201, "db/id": 201, uuid: "prop-place", title: "Place", "block/title": "Place",
        ident: "user.property/Place", "db/ident": ":user.property/Place",
        type: "property", "logseq.property/type": "string",
        "db/cardinality": "db.cardinality/one", "db/valueType": "db.type/string"
      },
      {
        id: 202, "db/id": 202, uuid: "prop-origin", title: "Origin", "block/title": "Origin",
        ident: "user.property/Origin", "db/ident": ":user.property/Origin",
        type: "property", "logseq.property/type": "node",
        "db/cardinality": "db.cardinality/one", "db/valueType": "db.type/ref"
      }
    ]
  });

  const payload = [
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:w2cfg", title: "Custom Schema Book" }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:HIGHLIGHT:w2cfg-1",
          entryType: "HIGHLIGHT",
          locator: "Ch 5",
          color: "yellow",
          text: "Custom tag quote."
        })
      ]
    }
  ];

  const preview = await engine.previewPayloads(mock.api, payload, {
    quoteStyle: "quote-tag",
    quoteTag: "Excerpt",
    locationProperty: "Place",
    sourceProperty: "Origin",
    colorTagMap: "yellow=MissingHighlightTag"
  });
  assert.equal(preview.schemaReport.quoteTagMatched, true);
  assert.equal(preview.schemaReport.locationMatched, true);
  assert.equal(preview.schemaReport.sourceMatched, true);
  assert.deepEqual(preview.schemaReport.missingColorTags, ["MissingHighlightTag"]);
  assert.equal(preview.warnings.some((w) => /MissingHighlightTag/.test(w)), true);

  const synced = await engine.syncPayloads(mock.api, payload, {
    quoteStyle: "quote-tag",
    quoteTag: "Excerpt",
    locationProperty: "Place",
    sourceProperty: "Origin",
    colorTagMap: "yellow=MissingHighlightTag"
  });
  assert.equal(synced.added, 1);
  const blk = Array.from(mock.blocks.values()).find((b) => b.title === "Custom tag quote.");
  assert.ok(blk);
  assert.ok(blk.tags.includes(101));
  assert.equal(blk.properties["user.property/Place"], "Ch 5");
  const bookPage = Array.from(mock.pages.values()).find((p) => p.title === "Custom Schema Book");
  assert.deepEqual(blk.properties["user.property/Origin"], { "db/id": bookPage.id });
});

test("Wave 2: Markdown colorTagMap avoids blockquote line and multi-word quoteTag uses #[[...]] with props at bottom", async () => {
  const md = createMarkdownLogseqMock();
  const payload = [
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:w2md", title: "MD Polish" }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:HIGHLIGHT:w2md-1",
          entryType: "HIGHLIGHT",
          color: "yellow",
          text: "Standalone quote without locator"
        })
      ]
    }
  ];

  // Blockquote mode: #Important must be after \n\n outside > line
  const s1 = await engine.syncPayloads(md.api, payload, {
    quoteStyle: "blockquote",
    colorTagMap: "yellow=Important"
  });
  assert.equal(s1.added, 1);
  const b1 = Array.from(md.blocks.values()).find((b) => b.content.includes("Standalone quote without locator"));
  assert.ok(b1);
  assert.match(b1.content, /^> Standalone quote without locator\n\n#Important\n/);

  // Multi-word quote-tag mode on Markdown: #Important and #[[Quote Tag]] before location:: / source::
  const md2 = createMarkdownLogseqMock();
  const payload2 = [
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:w2md2", title: "MD Quote Tag" }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:HIGHLIGHT:w2md2-1",
          entryType: "HIGHLIGHT",
          color: "yellow",
          locator: "Ch 2, p. 19",
          text: "Plain tagged quote"
        })
      ]
    }
  ];
  const s2 = await engine.syncPayloads(md2.api, payload2, {
    quoteStyle: "quote-tag",
    quoteTag: "Quote Tag",
    colorTagMap: "yellow=Important"
  });
  assert.equal(s2.added, 1);
  const b2 = Array.from(md2.blocks.values()).find((b) => b.content.includes("Plain tagged quote"));
  assert.ok(b2);
  assert.match(b2.content, /^Plain tagged quote #Important #\[\[Quote Tag\]\]\nlocation:: Ch 2, p\. 19\nsource:: \[\[MD Quote Tag\]\]\n/);
});

test("Wave 2: groupByChapter preserves sub-locators, skips noisy headings, and routes BOOK_NOTE/Notebook to Book Notes", async () => {
  const mock = createStrictDbLogseqMock(makeAdLucemPreset());
  const payload = [
    {
      book: model.normalizeBook({ sourceId: "libby", externalBookId: "libby:book:w2ch", title: "Chapter Polish" }),
      entries: [
        model.normalizeEntry({
          sourceId: "libby",
          syncId: "libby:HIGHLIGHT:c1",
          entryType: "HIGHLIGHT",
          locator: "Chapter 1 (12%)",
          text: "First sub-locator"
        }),
        model.normalizeEntry({
          sourceId: "libby",
          syncId: "libby:HIGHLIGHT:c2",
          entryType: "HIGHLIGHT",
          locator: "Chapter 3, p. 42",
          text: "Second sub-locator"
        }),
        model.normalizeEntry({
          sourceId: "libby",
          syncId: "libby:HIGHLIGHT:noisy1",
          entryType: "HIGHLIGHT",
          locator: "12.5%",
          text: "Bare percent entry"
        }),
        model.normalizeEntry({
          sourceId: "libby",
          syncId: "libby:HIGHLIGHT:noisy2",
          entryType: "HIGHLIGHT",
          locator: "p. 88",
          text: "Standalone page entry"
        }),
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:BOOK_NOTE:bn1",
          entryType: "BOOK_NOTE",
          locator: "Notebook",
          note: "Overall book reflection"
        }),
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "grimmory:NOTE:bn2",
          entryType: "NOTE",
          locator: "Notebook",
          note: "Another notebook thought"
        })
      ]
    }
  ];

  const stats = await engine.syncPayloads(mock.api, payload, {
    syncSectionHeading: "Synced Highlights",
    groupByChapter: true
  });
  assert.equal(stats.added, 6);
  assert.equal(stats.errors.length, 0);

  const section = Array.from(mock.blocks.values()).find((b) => b.title === "Synced Highlights");
  assert.ok(section);

  const ch1 = Array.from(mock.blocks.values()).find((b) => b.title === "Chapter 1");
  assert.ok(ch1);
  const c1Blk = Array.from(mock.blocks.values()).find((b) => b.parentUuid === ch1.uuid);
  assert.equal(c1Blk.title, "> First sub-locator\n\n— 12%");

  const ch3 = Array.from(mock.blocks.values()).find((b) => b.title === "Chapter 3");
  assert.ok(ch3);
  const c2Blk = Array.from(mock.blocks.values()).find((b) => b.parentUuid === ch3.uuid);
  assert.equal(c2Blk.title, "> Second sub-locator\n\n— p. 42");

  // Noisy headings must NOT be created
  assert.equal(Array.from(mock.blocks.values()).some((b) => b.title === "12.5%"), false);
  assert.equal(Array.from(mock.blocks.values()).some((b) => b.title === "p. 88"), false);
  const noisy1 = Array.from(mock.blocks.values()).find((b) => b.title.includes("Bare percent entry"));
  assert.equal(noisy1.parentUuid, section.uuid);
  const noisy2 = Array.from(mock.blocks.values()).find((b) => b.title.includes("Standalone page entry"));
  assert.equal(noisy2.parentUuid, section.uuid);

  // Both book notes routed under single "Book Notes" heading
  const bookNotesBlocks = Array.from(mock.blocks.values()).filter((b) => b.title === "Book Notes");
  assert.equal(bookNotesBlocks.length, 1);
  const bnChildren = Array.from(mock.blocks.values()).filter((b) => b.parentUuid === bookNotesBlocks[0].uuid);
  assert.equal(bnChildren.length, 2);
});

test("Wave 2: DB metadata creation types, numeric Year + fallback, Status node entity, and >1 author cardinality:one warning", async () => {
  // 1. Fresh graph with createMissingMetadataProperties: true
  const fresh = createStrictDbLogseqMock({ tags: [], properties: [] });
  await engine.syncPayloads(
    fresh.api,
    [
      {
        book: model.normalizeBook({
          sourceId: "grimmory",
          externalBookId: "grimmory:book:meta1",
          title: "Typed Meta Book",
          authors: ["Ada Lovelace", "Charles Babbage"],
          year: "1843",
          externalUrl: "https://example.com/notes"
        }),
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "grimmory:HIGHLIGHT:m1",
            entryType: "HIGHLIGHT",
            text: "Analytical Engine"
          })
        ]
      }
    ],
    { createMissingMetadataProperties: true }
  );

  const authorUpsert = fresh.createdProps.find((p) => p.key === "Author");
  const urlUpsert = fresh.createdProps.find((p) => p.key === "External URL");
  const yearUpsert = fresh.createdProps.find((p) => p.key === "Year");
  assert.deepEqual(authorUpsert.schema, { type: "node", cardinality: "many" });
  assert.deepEqual(urlUpsert.schema, { type: "url" });
  assert.deepEqual(yearUpsert.schema, { type: "number" });

  const typedPage = Array.from(fresh.pages.values()).find((p) => p.title === "Typed Meta Book");
  assert.equal(typedPage.properties[`plugin.property.${PLUGIN_ID}/Year`], 1843);

  // Non-numeric Year is skipped on numeric DB property with a warning
  const approxStats = await engine.syncPayloads(
    fresh.api,
    [
      {
        book: {
          ...model.normalizeBook({
            sourceId: "grimmory",
            externalBookId: "grimmory:book:meta2",
            title: "Approx Year Book"
          }),
          year: "c. 180 AD"
        },
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "grimmory:HIGHLIGHT:m2",
            entryType: "HIGHLIGHT",
            text: "Stoic quote"
          })
        ]
      }
    ],
    {}
  );
  const approxPage = Array.from(fresh.pages.values()).find((p) => p.title === "Approx Year Book");
  assert.equal(approxPage.properties[`plugin.property.${PLUGIN_ID}/Year`], undefined);
  assert.equal(
    approxStats.warnings.some((w) => /non-numeric year.*c\. 180 AD/i.test(w)),
    true
  );

  // 2. Status as type: "node" and Author with cardinality: one warning
  const nodeMock = createStrictDbLogseqMock({
    tags: [
      { id: 10, "db/id": 10, uuid: "tag-book", title: "Book", "block/title": "Book", ident: "user.class/Book", "db/ident": ":user.class/Book" }
    ],
    properties: [
      {
        id: 20, "db/id": 20, uuid: "prop-status", title: "Status", "block/title": "Status",
        ident: "user.property/Status", "db/ident": ":user.property/Status",
        type: "property", "logseq.property/type": "node",
        "db/cardinality": "db.cardinality/one", "db/valueType": "db.type/ref"
      },
      {
        id: 21, "db/id": 21, uuid: "prop-author-one", title: "Author", "block/title": "Author",
        ident: "user.property/Author", "db/ident": ":user.property/Author",
        type: "property", "logseq.property/type": "node",
        "db/cardinality": "db.cardinality/one", "db/valueType": "db.type/ref"
      }
    ]
  });

  const sNode = await engine.syncPayloads(
    nodeMock.api,
    [
      {
        book: model.normalizeBook({
          sourceId: "grimmory",
          externalBookId: "grimmory:book:node1",
          title: "Coauthored Book",
          authors: ["First Author", "Second Author"]
        }),
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "grimmory:HIGHLIGHT:n1",
            entryType: "HIGHLIGHT",
            text: "Node status check"
          })
        ]
      }
    ],
    { defaultBookStatus: "[[Reading]]" }
  );
  assert.equal(sNode.warnings.some((w) => /cardinality "one"/i.test(w)), true);
  const readingPage = Array.from(nodeMock.pages.values()).find((p) => p.title === "Reading");
  assert.ok(readingPage);
  const coBookPage = Array.from(nodeMock.pages.values()).find((p) => p.title === "Coauthored Book");
  assert.deepEqual(coBookPage.properties["user.property/Status"], { "db/id": readingPage.id });
});

test("Wave 2: depth-2 syncSectionHeading lookup, renderBookPageTitle cleanup, and multi-author collision match", async () => {
  // 1. Depth-2 section heading lookup (Notes -> Reference Jots)
  const mock = createStrictDbLogseqMock(makeAdLucemPreset());
  const bookPage = mock.seedPage("Nested Section Book", {
    tags: [1001],
    properties: { "plugin.property.logseq-reading-sync/reading-sync-id": "grimmory:book:nested" }
  });
  const notesBlk = mock.seedBlock(bookPage, bookPage.uuid, "Notes");
  const refJotsBlk = mock.seedBlock(bookPage, notesBlk.uuid, "Reference Jots");

  const s1 = await engine.syncPayloads(
    mock.api,
    [
      {
        book: model.normalizeBook({
          sourceId: "grimmory",
          externalBookId: "grimmory:book:nested",
          title: "Nested Section Book"
        }),
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "grimmory:HIGHLIGHT:nest-1",
            entryType: "HIGHLIGHT",
            text: "Placed under depth-2 heading"
          })
        ]
      }
    ],
    { syncSectionHeading: "Reference Jots" }
  );
  assert.equal(s1.added, 1);
  const placed = Array.from(mock.blocks.values()).find((b) => b.title.includes("Placed under depth-2 heading"));
  assert.equal(placed.parentUuid, refJotsBlk.uuid);
  assert.equal(
    Array.from(mock.blocks.values()).filter((b) => b.title === "Reference Jots").length,
    1
  );

  // 2. renderBookPageTitle sanitization & dangling separators
  assert.equal(
    engine.renderBookPageTitle({ title: "Dune" }, { bookPageTitleTemplate: "{{author}} - {{title}}" }),
    "Dune"
  );
  assert.equal(
    engine.renderBookPageTitle({ title: "Dune" }, { bookPageTitleTemplate: "{{title}} - {{year}}" }),
    "Dune"
  );
  assert.equal(
    engine.renderBookPageTitle(
      { title: "Dune", authors: ["Frank Herbert"] },
      { bookPageTitleTemplate: "{{title}} ({{author}}, {{year}})" }
    ),
    "Dune (Frank Herbert)"
  );
  assert.equal(
    engine.renderBookPageTitle(
      { title: "Dune", year: "1965" },
      { bookPageTitleTemplate: "{{title}} ({{author}}, {{year}})" }
    ),
    "Dune (1965)"
  );
  assert.equal(
    engine.renderBookPageTitle(
      { title: "Dune" },
      { bookPageTitleTemplate: "[[{{title}}]]\nNotes" }
    ),
    "Dune Notes"
  );

  // 3. Multi-author DB node ref array matches 2nd co-author during collision check
  const multiMock = createStrictDbLogseqMock(makeAdLucemPreset());
  const a1 = multiMock.seedPage("Alice First");
  const a2 = multiMock.seedPage("Bob Second");
  const existingMulti = multiMock.seedPage("Shared Coauthored", {
    properties: { "user.property/Creator-WQv4-lVJ": [{ "db/id": a1.id }, { "db/id": a2.id }] }
  });

  const s2 = await engine.syncPayloads(
    multiMock.api,
    [
      {
        book: model.normalizeBook({
          sourceId: "grimmory",
          externalBookId: "grimmory:book:multi-co",
          title: "Shared Coauthored",
          authors: ["Bob Second"]
        }),
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "grimmory:HIGHLIGHT:mc-1",
            entryType: "HIGHLIGHT",
            text: "Matches second co-author"
          })
        ]
      }
    ],
    {}
  );
  assert.equal(s2.syncedBooks[0].pageUuid, existingMulti.uuid);
  assert.equal(s2.syncedBooks[0].disambiguated, false);
});

test("Wave 2: grouped journal summary reuses Reading Sync, distinguishes highlights vs notes, guards >10 books, and emits onProgress", async () => {
  const mock = createStrictDbLogseqMock(makeAdLucemPreset());
  const progressEvents = [];

  const s1 = await engine.syncPayloads(
    mock.api,
    [
      {
        book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:j1", title: "Meditations" }),
        entries: [
          model.normalizeEntry({ sourceId: "grimmory", syncId: "j:h1", entryType: "HIGHLIGHT", text: "H1" }),
          model.normalizeEntry({ sourceId: "grimmory", syncId: "j:h2", entryType: "HIGHLIGHT", text: "H2" }),
          model.normalizeEntry({ sourceId: "grimmory", syncId: "j:n1", entryType: "NOTE", note: "N1" })
        ]
      }
    ],
    { linkNewHighlightsInJournal: true },
    { onProgress: (evt) => progressEvents.push(evt) }
  );
  assert.equal(s1.added, 3);
  assert.equal(mock.journalBlocks.length, 1);
  assert.equal(mock.journalBlocks[0].content, "Reading Sync");
  const jParent = mock.journalBlocks[0];
  let jChildren = Array.from(mock.blocks.values()).filter((b) => b.parentUuid === jParent.uuid);
  assert.equal(jChildren.length, 1);
  assert.equal(jChildren[0].content, "[[Meditations]] (+2 highlights, 1 note)");

  assert.equal(progressEvents[0].phase, "schema");
  assert.ok(progressEvents.some((e) => e.phase === "book" && e.currentBook === "Meditations"));
  assert.equal(progressEvents[progressEvents.length - 1].phase, "done");

  // Second sync with 12 books reuses existing "Reading Sync" parent and emits ONE concise backlog line
  const backlogPayloads = [];
  for (let i = 1; i <= 12; i++) {
    backlogPayloads.push({
      book: model.normalizeBook({
        sourceId: "grimmory",
        externalBookId: `grimmory:book:bulk-${i}`,
        title: `Bulk Book ${i}`
      }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: `bulk:h:${i}`,
          entryType: "HIGHLIGHT",
          text: `Highlight ${i}`
        })
      ]
    });
  }
  const s2 = await engine.syncPayloads(mock.api, backlogPayloads, { linkNewHighlightsInJournal: true });
  assert.equal(s2.booksProcessed, 12);
  assert.equal(mock.journalBlocks.length, 1); // reused existing "Reading Sync"
  jChildren = Array.from(mock.blocks.values()).filter((b) => b.parentUuid === jParent.uuid);
  assert.equal(jChildren.length, 2);
  assert.equal(jChildren[1].content, "Imported notes from 12 books (+12 highlights)");
});

test("Wave 2: includeSourceLink and DB quote-tag hasLocationProp=false passed cleanly from syncPayloads", async () => {
  // 1. includeSourceLink in blockquote mode
  const bqMock = createStrictDbLogseqMock(makeAdLucemPreset());
  await engine.syncPayloads(
    bqMock.api,
    [
      {
        book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:sl1", title: "Source Link Book" }),
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "sl:1",
            entryType: "HIGHLIGHT",
            locator: "Ch 4",
            text: "Attributed quote."
          })
        ]
      }
    ],
    { quoteStyle: "blockquote", includeSourceLink: true }
  );
  const bqBlk = Array.from(bqMock.blocks.values()).find((b) => b.title.includes("Attributed quote."));
  assert.equal(bqBlk.title, "> Attributed quote.\n\n— Ch 4 ([[Source Link Book]])");

  // 2. DB quote-tag WITHOUT Location property keeps locator visible
  const qtNoLocMock = createStrictDbLogseqMock(makeAdLucemPreset());
  await engine.syncPayloads(
    qtNoLocMock.api,
    [
      {
        book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:qt-noloc", title: "No Loc Book" }),
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "qtnl:1",
            entryType: "HIGHLIGHT",
            locator: "Ch 9, p. 120",
            text: "Unlost locator quote."
          })
        ]
      }
    ],
    { quoteStyle: "quote-tag" }
  );
  const qtBlk = Array.from(qtNoLocMock.blocks.values()).find((b) => b.title.includes("Unlost locator quote."));
  assert.equal(qtBlk.title, "Unlost locator quote.\n— Ch 9, p. 120");
});

test("Wave 2 review fixes: slugified MD quote-tag keys, schemaReport names, boundary-aware tag check, and numeric db.type/long year skip", async () => {
  // 1. MD quote-tag slugifies multi-word inline property keys & boundary-aware tag matching
  const md = createMarkdownLogseqMock();
  const mdStats = await engine.syncPayloads(
    md.api,
    [
      {
        book: model.normalizeBook({
          sourceId: "grimmory",
          externalBookId: "grimmory:book:w2fix-md",
          title: "MD Slug Book"
        }),
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "w2fix:1",
            entryType: "HIGHLIGHT",
            locator: "p. 42",
            color: "yellow",
            text: "Discussing #Quotes and #reference concepts"
          }),
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "w2fix:2",
            entryType: "HIGHLIGHT",
            locator: "p. 43",
            color: "green",
            text: "Already tagged with #Quote and #ref here"
          })
        ]
      }
    ],
    {
      quoteStyle: "quote-tag",
      quoteTag: "Quote",
      locationProperty: "Page Number",
      sourceProperty: "Book Source",
      colorTagMap: "yellow=ref, green=ref"
    }
  );
  assert.equal(mdStats.added, 2);
  assert.equal(mdStats.schemaReport.quoteTagName, "Quote");
  assert.equal(mdStats.schemaReport.locationPropertyName, "Page Number");
  assert.equal(mdStats.schemaReport.sourcePropertyName, "Book Source");

  const b1 = Array.from(md.blocks.values()).find((b) => b.content.includes("Discussing #Quotes"));
  assert.ok(b1);
  // #Quotes must NOT suppress #Quote, #reference must NOT suppress #ref, and keys must be slugified
  assert.match(
    b1.content,
    /^Discussing #Quotes and #reference concepts #ref #Quote\npage-number:: p\. 42\nbook-source:: \[\[MD Slug Book\]\]\n/
  );

  const b2 = Array.from(md.blocks.values()).find((b) => b.content.includes("Already tagged with"));
  assert.ok(b2);
  // Exact #Quote and #ref MUST NOT be duplicated
  assert.match(
    b2.content,
    /^Already tagged with #Quote and #ref here\npage-number:: p\. 43\nbook-source:: \[\[MD Slug Book\]\]\n/
  );

  // 2. schemaReport exposes custom names on DB graph and on empty payload fallback
  const emptyStats = await engine.syncPayloads(md.api, [], {
    quoteTag: "Excerpt",
    locationProperty: "Page Number",
    sourceProperty: "Book Source"
  });
  assert.equal(emptyStats.schemaReport.quoteTagName, "Excerpt");
  assert.equal(emptyStats.schemaReport.locationPropertyName, "Page Number");
  assert.equal(emptyStats.schemaReport.sourcePropertyName, "Book Source");

  const dbLong = createStrictDbLogseqMock({
    tags: [
      { id: 10, "db/id": 10, uuid: "tag-book", title: "Book", "block/title": "Book", ident: "user.class/Book", "db/ident": ":user.class/Book" }
    ],
    properties: [
      {
        id: 20, "db/id": 20, uuid: "prop-year-long", title: "Year", "block/title": "Year",
        ident: "user.property/Year", "db/ident": ":user.property/Year",
        type: "property", "db/valueType": "db.type/long",
        "db/cardinality": "db.cardinality/one"
      }
    ]
  });

  const dbStats = await engine.syncPayloads(
    dbLong.api,
    [
      {
        book: {
          ...model.normalizeBook({
            sourceId: "grimmory",
            externalBookId: "grimmory:book:w2fix-long",
            title: "Long Year Book"
          }),
          year: "circa 1920"
        },
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "w2fix:long:1",
            entryType: "HIGHLIGHT",
            text: "Long property year check"
          })
        ]
      }
    ],
    {
      quoteTag: "Excerpt",
      locationProperty: "Page Number",
      sourceProperty: "Book Source"
    }
  );
  assert.equal(dbStats.schemaReport.quoteTagName, "Excerpt");
  assert.equal(dbStats.schemaReport.locationPropertyName, "Page Number");
  assert.equal(dbStats.schemaReport.sourcePropertyName, "Book Source");
  const longPage = Array.from(dbLong.pages.values()).find((p) => p.title === "Long Year Book");
  assert.equal(longPage.properties["user.property/Year"], undefined);
  assert.equal(dbStats.warnings.some((w) => /non-numeric year.*circa 1920/i.test(w)), true);

  // String Year property still preserves non-numeric year strings
  const dbStr = createStrictDbLogseqMock({
    tags: [
      { id: 10, "db/id": 10, uuid: "tag-book", title: "Book", "block/title": "Book", ident: "user.class/Book", "db/ident": ":user.class/Book" }
    ],
    properties: [
      {
        id: 21, "db/id": 21, uuid: "prop-year-str", title: "Year", "block/title": "Year",
        ident: "user.property/Year", "db/ident": ":user.property/Year",
        type: "property", "logseq.property/type": "string", "db/valueType": "db.type/string",
        "db/cardinality": "db.cardinality/one"
      }
    ]
  });
  const strStats = await engine.syncPayloads(
    dbStr.api,
    [
      {
        book: {
          ...model.normalizeBook({
            sourceId: "grimmory",
            externalBookId: "grimmory:book:w2fix-str",
            title: "String Year Book"
          }),
          year: "circa 1920"
        },
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "w2fix:str:1",
            entryType: "HIGHLIGHT",
            text: "String property year check"
          })
        ]
      }
    ],
    {}
  );
  const strPage = Array.from(dbStr.pages.values()).find((p) => p.title === "String Year Book");
  assert.equal(strPage.properties["user.property/Year"], "circa 1920");
  assert.equal(strStats.warnings.some((w) => /non-numeric year/i.test(w)), false);
});

test("Wave 3A-3: DB global syncId prefetch runs once per sync, cuts query count, preserves duplicate detection, and falls back when prefetch fails", async () => {
  const mock = createStrictDbLogseqMock(makeAdLucemPreset());
  const queries = [];
  const origQuery = mock.api.DB.datascriptQuery;
  mock.api.DB.datascriptQuery = async (query, ...args) => {
    queries.push(String(query || ""));
    return origQuery(query, ...args);
  };

  const entries = [];
  for (let i = 1; i <= 20; i++) {
    entries.push(
      model.normalizeEntry({
        sourceId: "grimmory",
        syncId: `grimmory:HIGHLIGHT:pf-${i}`,
        entryType: "HIGHLIGHT",
        text: `Highlight number ${i}`
      })
    );
  }

  const stats = await engine.syncPayloads(
    mock.api,
    [
      {
        book: model.normalizeBook({
          sourceId: "grimmory",
          externalBookId: "grimmory:book:pf-1",
          title: "Scale Test Book"
        }),
        entries
      }
    ],
    {}
  );

  assert.equal(stats.added, 20);
  // Prefetch queries should be 1-2 per tracking attr keyword, NOT per entry (20 * 6 = 120)
  const prefetchQueries = queries.filter((q) => /:where\s+\[\?b\s+:[^\s\]]+\s+_\]\s*\]$/.test(q));
  const targetedLookupQueries = queries.filter((q) => q.includes(":in $ ?target"));
  assert.ok(prefetchQueries.length >= 1 && prefetchQueries.length <= 4, `unexpected prefetch query count: ${prefetchQueries.length}`);
  assert.equal(targetedLookupQueries.length, 0, "targeted per-entry queries should be skipped when prefetch succeeded");
  assert.ok(queries.length < 25, `expected far fewer than 20*6 queries, got ${queries.length}`);

  // Duplicate detection through globalSyncIdMap on a moved block
  const dupMock = createStrictDbLogseqMock(makeLegacyDemoPreset());
  const sidKey = "plugin.property.logseq-reading-sync/reading-sync-id";
  const pageA = dupMock.seedPage("Other Page A");
  const pageB = dupMock.seedPage("Other Page B");
  const r1 = dupMock.seedRefEntity("grimmory:HIGHLIGHT:dup-global");
  const r2 = dupMock.seedRefEntity("grimmory:HIGHLIGHT:dup-global");
  dupMock.seedBlock(pageA, pageA.uuid, "Moved dup 1", { properties: { [sidKey]: { "db/id": r1.id } } });
  dupMock.seedBlock(pageB, pageB.uuid, "Moved dup 2", { properties: { [sidKey]: { "db/id": r2.id } } });
  const dupStats = await engine.syncPayloads(
    dupMock.api,
    [
      {
        book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:dup-g", title: "Dup Target" }),
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "grimmory:HIGHLIGHT:dup-global",
            entryType: "HIGHLIGHT",
            text: "Moved dup 1"
          })
        ]
      }
    ],
    {}
  );
  assert.ok(dupStats.warnings.some((w) => /Duplicate blocks \(2\) found for sync ID grimmory:HIGHLIGHT:dup-global/i.test(w)));

  // Fallback when prefetch query throws
  const fbMock = createStrictDbLogseqMock(makeLegacyDemoPreset());
  const fbPage = fbMock.seedPage("Fallback Source");
  const fbRef = fbMock.seedRefEntity("grimmory:HIGHLIGHT:fb-1");
  fbMock.seedBlock(fbPage, fbPage.uuid, "Existing moved block", { properties: { [sidKey]: { "db/id": fbRef.id } } });
  const origFbQuery = fbMock.api.DB.datascriptQuery;
  let targetedCalled = 0;
  fbMock.api.DB.datascriptQuery = async (query, ...args) => {
    const q = String(query || "");
    if (/:where\s+\[\?b\s+:[^\s\]]+\s+_\]\s*\]$/.test(q)) {
      throw new Error("Simulated unsupported global scan");
    }
    if (q.includes(":in $ ?target")) targetedCalled++;
    return origFbQuery(query, ...args);
  };
  const fbStats = await engine.syncPayloads(
    fbMock.api,
    [
      {
        book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:fb-book", title: "Fallback Target" }),
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "grimmory:HIGHLIGHT:fb-1",
            entryType: "HIGHLIGHT",
            text: "Existing moved block"
          })
        ]
      }
    ],
    {}
  );
  assert.ok(targetedCalled > 0, "should fall back to targeted query when prefetch throws");
  assert.equal(fbStats.skippedLocalEdit, 1);
  assert.equal(fbStats.added, 0);
});

test("Wave 3A-3: adaptive template wait polls [30, 60, 120]ms, stops as soon as template appears, and skips when tree is non-empty or no template exists", async () => {
  // Case 1: template block appears after the first 30ms poll -> stops after exactly 2 tree reads
  const mockPoll = createStrictDbLogseqMock(makeAdLucemPreset());
  const origGetTree = mockPoll.api.Editor.getPageBlocksTree;
  let treeCalls = 0;
  const start = Date.now();
  mockPoll.api.Editor.getPageBlocksTree = async (uuid) => {
    treeCalls++;
    if (treeCalls === 2) {
      const page = mockPoll.pages.get(uuid);
      if (page) {
        mockPoll.seedBlock(page, uuid, "Reference Jots");
      }
    }
    return origGetTree(uuid);
  };

  await engine.syncPayloads(
    mockPoll.api,
    [
      {
        book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:tpl-1", title: "Delayed Template" }),
        entries: [
          model.normalizeEntry({ sourceId: "grimmory", syncId: "tpl:1", entryType: "HIGHLIGHT", text: "Inside delayed template" })
        ]
      }
    ],
    { syncSectionHeading: "Reference Jots" }
  );
  const elapsed = Date.now() - start;
  assert.equal(treeCalls, 2, "should stop polling immediately after template appears on first poll");
  assert.ok(elapsed < 180, `expected wait to stop after ~30ms, took ${elapsed}ms`);

  // Case 2: page already has blocks -> zero extra polls
  const mockImmediate = createStrictDbLogseqMock(
    makeAdLucemPreset({
      onTagAdded: async (target, tag, api) => {
        if (target.kind === "page" && tag.uuid === "tag-book") {
          await api.Editor.appendBlockInPage(target.uuid, "Reference Jots");
        }
      }
    })
  );
  let immediateCalls = 0;
  const origImmTree = mockImmediate.api.Editor.getPageBlocksTree;
  mockImmediate.api.Editor.getPageBlocksTree = async (uuid) => {
    immediateCalls++;
    return origImmTree(uuid);
  };
  await engine.syncPayloads(
    mockImmediate.api,
    [
      {
        book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:tpl-2", title: "Immediate Template" }),
        entries: [
          model.normalizeEntry({ sourceId: "grimmory", syncId: "tpl:2", entryType: "HIGHLIGHT", text: "Instant template" })
        ]
      }
    ],
    { syncSectionHeading: "Reference Jots" }
  );
  assert.equal(immediateCalls, 1, "should not poll when page tree already has blocks");

  // Case 3: no template exists on 4 new books -> books 3 & 4 skip polling completely (1 call each)
  const mockEmpty = createStrictDbLogseqMock(makeAdLucemPreset());
  const callsPerPage = new Map();
  const origEmptyTree = mockEmpty.api.Editor.getPageBlocksTree;
  mockEmpty.api.Editor.getPageBlocksTree = async (uuid) => {
    callsPerPage.set(uuid, (callsPerPage.get(uuid) || 0) + 1);
    return origEmptyTree(uuid);
  };
  const fourBooks = [1, 2, 3, 4].map((i) => ({
    book: model.normalizeBook({ sourceId: "grimmory", externalBookId: `grimmory:book:notpl-${i}`, title: `NoTpl ${i}` }),
    entries: [model.normalizeEntry({ sourceId: "grimmory", syncId: `notpl:${i}`, entryType: "HIGHLIGHT", text: `H${i}` })]
  }));
  await engine.syncPayloads(mockEmpty.api, fourBooks, { syncSectionHeading: "Synced Highlights" });
  const counts = Array.from(callsPerPage.values());
  assert.deepEqual(counts, [4, 4, 1, 1], "should cap template polling after 2 consecutive empty newly tagged pages");
});

test("Wave 3A-3: selective sync & ignore filtering and externalBookId on syncedBooks", async () => {
  const mock = createStrictDbLogseqMock(makeAdLucemPreset());
  const payloads = [
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:keep", title: "Keep Me" }),
      entries: [model.normalizeEntry({ sourceId: "grimmory", syncId: "sel:keep", entryType: "HIGHLIGHT", text: "Keep" })]
    },
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:unchecked", title: "Unchecked" }),
      entries: [model.normalizeEntry({ sourceId: "grimmory", syncId: "sel:un", entryType: "HIGHLIGHT", text: "Unchecked" })]
    },
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:ignored", title: "Ignored" }),
      entries: [model.normalizeEntry({ sourceId: "grimmory", syncId: "sel:ig", entryType: "HIGHLIGHT", text: "Ignored" })]
    }
  ];

  // Preview excludes ignoredBookIds but keeps all other books (even if selectedBookIds is passed)
  const preview = await engine.previewPayloads(
    mock.api,
    payloads,
    {},
    { ignoredBookIds: ["grimmory:book:ignored"], selectedBookIds: new Set(["grimmory:book:keep"]) }
  );
  assert.equal(preview.ignoredBooksCount, 1);
  assert.deepEqual(
    preview.syncedBooks.map((b) => b.externalBookId),
    ["grimmory:book:keep", "grimmory:book:unchecked"]
  );

  // Live sync excludes ignoredBookIds AND unselected books
  const live = await engine.syncPayloads(
    mock.api,
    payloads,
    {},
    {
      ignoredBookIds: new Set(["grimmory:book:ignored"]),
      selectedBookIds: ["grimmory:book:keep"]
    }
  );
  assert.equal(live.ignoredBooksCount, 1);
  assert.equal(live.booksProcessed, 1);
  assert.equal(live.added, 1);
  assert.deepEqual(
    live.syncedBooks.map((b) => b.externalBookId),
    ["grimmory:book:keep"]
  );
  assert.equal(Array.from(mock.pages.values()).some((p) => p.title === "Keep Me"), true);
  assert.equal(Array.from(mock.pages.values()).some((p) => p.title === "Unchecked"), false);
  assert.equal(Array.from(mock.pages.values()).some((p) => p.title === "Ignored"), false);

  // Empty selectedBookIds skips all books during non-dry-run sync
  const none = await engine.syncPayloads(mock.api, payloads, {}, { selectedBookIds: [] });
  assert.equal(none.booksProcessed, 0);
  assert.equal(none.added, 0);
});

test("Wave 3A-3: tombstone mode skips re-creating missing entries and populates syncedEntryIds", async () => {
  const mock = createStrictDbLogseqMock(makeAdLucemPreset());
  const payload = [
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:tomb", title: "Tombstone Book" }),
      entries: [
        model.normalizeEntry({ sourceId: "grimmory", syncId: "tomb:existing", entryType: "HIGHLIGHT", text: "Existing" }),
        model.normalizeEntry({ sourceId: "grimmory", syncId: "tomb:deleted", entryType: "HIGHLIGHT", text: "Deleted" }),
        model.normalizeEntry({ sourceId: "grimmory", syncId: "tomb:fresh", entryType: "HIGHLIGHT", text: "Fresh" })
      ]
    }
  ];

  // Initial sync creates only tomb:existing (by syncing a single-entry subset first)
  const s1 = await engine.syncPayloads(
    mock.api,
    [{ book: payload[0].book, entries: [payload[0].entries[0]] }],
    {}
  );
  assert.deepEqual(s1.syncedEntryIds, ["tomb:existing"]);

  // Preview with skipDeletedEntries + tombstoneSyncIds reports skippedDeleted cleanly
  const preview = await engine.previewPayloads(
    mock.api,
    payload,
    { skipDeletedEntries: true },
    { tombstoneSyncIds: ["tomb:deleted", "tomb:existing"] }
  );
  assert.equal(preview.skippedDeleted, 1);
  assert.equal(preview.added, 1);
  assert.equal(preview.unchanged, 1);
  assert.equal(preview.syncedBooks[0].skippedDeleted, 1);
  assert.deepEqual(preview.syncedEntryIds.sort(), ["tomb:existing", "tomb:fresh"]);

  // Live sync skips re-creating tomb:deleted, keeps tomb:existing (unchanged), creates tomb:fresh
  const s2 = await engine.syncPayloads(
    mock.api,
    payload,
    { skipDeletedEntries: true },
    { tombstoneSyncIds: new Set(["tomb:deleted", "tomb:existing"]) }
  );
  assert.equal(s2.skippedDeleted, 1);
  assert.equal(s2.added, 1);
  assert.equal(s2.unchanged, 1);
  assert.equal(s2.syncedBooks[0].skippedDeleted, 1);
  assert.deepEqual(s2.syncedEntryIds.sort(), ["tomb:existing", "tomb:fresh"]);
  const blockTexts = Array.from(mock.blocks.values()).map((b) => b.title);
  assert.equal(blockTexts.some((t) => t.includes("Deleted")), false);
  assert.equal(blockTexts.some((t) => t.includes("Fresh")), true);

  // Also test !page && dryRun path
  const emptyMock = createStrictDbLogseqMock(makeAdLucemPreset());
  const emptyPrev = await engine.previewPayloads(
    emptyMock.api,
    payload,
    { skipDeletedEntries: true },
    { tombstoneSyncIds: ["tomb:deleted"] }
  );
  assert.equal(emptyPrev.skippedDeleted, 1);
  assert.equal(emptyPrev.added, 2);
  assert.equal(emptyPrev.syncedBooks[0].skippedDeleted, 1);
  assert.deepEqual(emptyPrev.syncedEntryIds.sort(), ["tomb:existing", "tomb:fresh"]);
});

test("Wave 3A-3: normalizeIsbn delegates to model.normalizeIsbn13 when available and falls back cleanly otherwise", async () => {
  const makeIsbnDbMock = () =>
    createStrictDbLogseqMock({
      tags: [
        {
          id: 10,
          "db/id": 10,
          uuid: "tag-book",
          title: "Book",
          "block/title": "Book",
          ident: "user.class/Book",
          "db/ident": ":user.class/Book"
        }
      ],
      properties: [
        {
          id: 30,
          "db/id": 30,
          uuid: "prop-isbn",
          title: "ISBN",
          "block/title": "ISBN",
          ident: "user.property/ISBN",
          "db/ident": ":user.property/ISBN",
          type: "property",
          "logseq.property/type": "string",
          "db/valueType": "db.type/string",
          "db/cardinality": "db.cardinality/one"
        }
      ]
    });

  // 1. With model.normalizeIsbn13 available: ISBN-10 and ISBN-13 unify onto the same page
  const origNormalizeIsbn13 = model.normalizeIsbn13;
  model.normalizeIsbn13 = (raw) => {
    const clean = String(raw == null ? "" : raw).replace(/[^0-9Xx]/g, "").toUpperCase();
    if (clean === "0735211299") return "9780735211292";
    if (clean === "9780735211292") return "9780735211292";
    return "";
  };
  try {
    const mock = makeIsbnDbMock();
    const s1 = await engine.syncPayloads(
      mock.api,
      [
        {
          book: model.normalizeBook({
            sourceId: "grimmory",
            externalBookId: "grimmory:book:isbn10",
            title: "Atomic Habits",
            isbn: "0-7352-1129-9"
          }),
          entries: [
            model.normalizeEntry({ sourceId: "grimmory", syncId: "isbn:1", entryType: "HIGHLIGHT", text: "From ISBN-10" })
          ]
        }
      ],
      {}
    );
    const s2 = await engine.syncPayloads(
      mock.api,
      [
        {
          book: model.normalizeBook({
            sourceId: "kindle",
            externalBookId: "kindle:book:isbn13",
            title: "Atomic Habits (Kindle Edition)",
            isbn: "978-0-7352-1129-2"
          }),
          entries: [
            model.normalizeEntry({ sourceId: "kindle", syncId: "isbn:2", entryType: "HIGHLIGHT", text: "From ISBN-13" })
          ]
        }
      ],
      {}
    );
    assert.equal(mock.pages.size, 1, "ISBN-10 and ISBN-13 should unify onto one DB page");
    assert.equal(s1.syncedBooks[0].pageUuid, s2.syncedBooks[0].pageUuid);
  } finally {
    if (origNormalizeIsbn13 === undefined) delete model.normalizeIsbn13;
    else model.normalizeIsbn13 = origNormalizeIsbn13;
  }

  // 2. Without model.normalizeIsbn13: fallback strips hyphens/spaces and uppercases
  const fbMock = makeIsbnDbMock();
  await engine.syncPayloads(
    fbMock.api,
    [
      {
        book: model.normalizeBook({
          sourceId: "grimmory",
          externalBookId: "grimmory:book:fb-isbn-1",
          title: "Fallback ISBN",
          isbn: "978-0-7352-1129-2"
        }),
        entries: [
          model.normalizeEntry({ sourceId: "grimmory", syncId: "fbisbn:1", entryType: "HIGHLIGHT", text: "Hyphenated" })
        ]
      }
    ],
    {}
  );
  await engine.syncPayloads(
    fbMock.api,
    [
      {
        book: model.normalizeBook({
          sourceId: "kindle",
          externalBookId: "kindle:book:fb-isbn-2",
          title: "Fallback ISBN Copy",
          isbn: "9780735211292"
        }),
        entries: [
          model.normalizeEntry({ sourceId: "kindle", syncId: "fbisbn:2", entryType: "HIGHLIGHT", text: "Compact" })
        ]
      }
    ],
    {}
  );
  assert.equal(fbMock.pages.size, 1, "fallback normalizeIsbn should still unify hyphenated and compact ISBN-13");
});

test("createReadOnlyLogseqProxy blocks mutating methods and preserves bound read methods", async () => {
  assert.equal(engine.createReadOnlyLogseqProxy(null), null);
  assert.equal(engine.createReadOnlyLogseqProxy(undefined), undefined);
  assert.equal(engine.createReadOnlyLogseqProxy("raw"), "raw");
  assert.equal(engine.createReadOnlyLogseqProxy(42), 42);

  const rawApi = {
    label: "top-ctx",
    updateSettings() {
      throw new Error("should not reach raw updateSettings");
    },
    useSettingsSchema() {
      throw new Error("should not reach raw useSettingsSchema");
    },
    readTop() {
      return this.label;
    },
    Editor: {
      prefix: "editor-ctx",
      async getPage(name) {
        return `${this.prefix}:${name}`;
      },
      async getAllPages() {
        return [`${this.prefix}:all`];
      },
      async getPageBlocksTree(uuid) {
        return [`${this.prefix}:tree:${uuid}`];
      },
      async getPageProperties(uuid) {
        return { ctx: this.prefix, uuid };
      },
      async getBlock(uuid) {
        return { ctx: this.prefix, uuid };
      },
      async getBlockProperties(uuid) {
        return { ctx: this.prefix, uuid };
      },
      async getAllTags() {
        return [`${this.prefix}:tags`];
      },
      async getAllProperties() {
        return [`${this.prefix}:props`];
      },
      async getProperty(k) {
        return `${this.prefix}:${k}`;
      },
      createPage() {},
      insertBlock() {},
      appendBlockInPage() {},
      prependBlockInPage() {},
      updateBlock() {},
      upsertBlockProperty() {},
      addBlockTag() {},
      upsertProperty() {},
      createTag() {},
      addTagProperty() {},
      createJournalPage() {},
      insertBatchBlock() {},
      moveBlock() {},
      renamePage() {},
      editBlock() {},
      setBlockCollapsed() {},
      upsertBlockProperties() {},
      saveFocusedCodeEditorContent() {}
    },
    App: {
      name: "app-ctx",
      async checkCurrentIsDbGraph() {
        return this.name === "app-ctx";
      },
      async getCurrentGraph() {
        return { name: this.name };
      },
      pushState() {}
    },
    DB: {
      tag: "db-ctx",
      async datascriptQuery(q) {
        return [[`${this.tag}:${q}`]];
      },
      q(q) {
        return `${this.tag}:${q}`;
      }
    }
  };

  const proxy = engine.createReadOnlyLogseqProxy(rawApi);

  // Blocked top-level methods
  for (const method of ["updateSettings", "useSettingsSchema"]) {
    assert.throws(() => proxy[method]({}), /Blocked write attempt during preview/);
  }

  // Blocked Editor methods
  const blockedEditorMethods = [
    "createPage",
    "insertBlock",
    "appendBlockInPage",
    "prependBlockInPage",
    "updateBlock",
    "upsertBlockProperty",
    "addBlockTag",
    "upsertProperty",
    "createTag",
    "addTagProperty",
    "createJournalPage",
    "insertBatchBlock",
    "moveBlock",
    "renamePage",
    "editBlock",
    "setBlockCollapsed",
    "upsertBlockProperties",
    "saveFocusedCodeEditorContent"
  ];
  for (const method of blockedEditorMethods) {
    assert.throws(
      () => proxy.Editor[method]("arg"),
      new RegExp(`Blocked write attempt during preview:.*${method}`),
      `Expected Editor.${method} to be blocked`
    );
  }

  // Blocked unknown top-level mutator/method via strict allowlist
  assert.throws(() => proxy.readTop(), /Blocked write attempt during preview:.*readTop/);
  assert.throws(() => proxy.someFutureTopLevelMutator(), /Blocked write attempt during preview:.*someFutureTopLevelMutator/);

  // Blocked App methods (known and unknown future mutators)
  assert.throws(() => proxy.App.pushState("page"), /Blocked write attempt during preview:.*pushState/);
  assert.throws(() => proxy.App.someFutureAppMutator(), /Blocked write attempt during preview:.*App\.someFutureAppMutator/);

  // Blocked DB methods (strict allowlist)
  assert.throws(() => proxy.DB.transact([]), /Blocked write attempt during preview:.*DB\.transact/);
  assert.throws(() => proxy.DB.someFutureDbMutator(), /Blocked write attempt during preview:.*DB\.someFutureDbMutator/);

  // Blocked unknown future Editor mutator
  assert.throws(() => proxy.Editor.someFutureEditorMutator(), /Blocked write attempt during preview:.*Editor\.someFutureEditorMutator/);

  // Even when a blocked method is missing from rawApi, calling it on the proxy throws
  const minimalProxy = engine.createReadOnlyLogseqProxy({ baseInfo: { id: "test" }, Editor: {}, App: {}, DB: {} });
  assert.deepEqual(minimalProxy.baseInfo, { id: "test" });
  assert.throws(() => minimalProxy.updateSettings({}), /Blocked write attempt during preview/);
  assert.throws(() => minimalProxy.Editor.createPage("X"), /Blocked write attempt during preview/);
  assert.throws(() => minimalProxy.App.anyUnknownCall(), /Blocked write attempt during preview/);
  assert.throws(() => minimalProxy.DB.anyUnknownCall(), /Blocked write attempt during preview/);
  const absentNsProxy = engine.createReadOnlyLogseqProxy({ Editor: {} });
  assert.equal(absentNsProxy.App, undefined);
  assert.equal(absentNsProxy.DB, undefined);

  // Read methods pass through with proper `this` binding
  assert.equal(await proxy.Editor.getPage("Dune"), "editor-ctx:Dune");
  assert.deepEqual(await proxy.Editor.getAllPages(), ["editor-ctx:all"]);
  assert.deepEqual(await proxy.Editor.getPageBlocksTree("u1"), ["editor-ctx:tree:u1"]);
  assert.deepEqual(await proxy.Editor.getPageProperties("u1"), { ctx: "editor-ctx", uuid: "u1" });
  assert.deepEqual(await proxy.Editor.getBlock("u1"), { ctx: "editor-ctx", uuid: "u1" });
  assert.deepEqual(await proxy.Editor.getBlockProperties("u1"), { ctx: "editor-ctx", uuid: "u1" });
  assert.deepEqual(await proxy.Editor.getAllTags(), ["editor-ctx:tags"]);
  assert.deepEqual(await proxy.Editor.getAllProperties(), ["editor-ctx:props"]);
  assert.equal(await proxy.Editor.getProperty("Author"), "editor-ctx:Author");
  assert.equal(await proxy.App.checkCurrentIsDbGraph(), true);
  assert.deepEqual(await proxy.App.getCurrentGraph(), { name: "app-ctx" });
  assert.deepEqual(await proxy.DB.datascriptQuery("[:find ?e]"), [["db-ctx:[:find ?e]"]]);
  assert.equal(proxy.DB.q("[:find ?e]"), "db-ctx:[:find ?e]");
  assert.equal(proxy.Editor, proxy.Editor);
});

test("dryRun on DB graph performs zero writes and collects up to 3 accurate sampleNotes", async () => {
  const mock = createStrictDbLogseqMock(makeAdLucemPreset());
  const existingBook = model.normalizeBook({
    sourceId: "grimmory",
    externalBookId: "grimmory:book:existing-db",
    title: "Existing DB Book",
    authors: ["Ada Lovelace"]
  });
  const entryToUpdate = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "db:upd:1",
    entryType: "HIGHLIGHT",
    text: "Original quote text",
    note: "Initial note",
    chapter: "Chapter 1",
    locator: "Chapter 1, p. 12"
  });
  const newBook = model.normalizeBook({
    sourceId: "grimmory",
    externalBookId: "grimmory:book:new-db",
    title: "Brand New DB Book",
    authors: ["Alan Turing"]
  });
  const ignoredBook = model.normalizeBook({
    sourceId: "grimmory",
    externalBookId: "grimmory:book:ignored-db",
    title: "Ignored DB Book"
  });

  // Seed existing book and one entry via real sync
  await engine.syncPayloads(
    mock.api,
    [{ book: existingBook, entries: [entryToUpdate] }],
    { groupByChapter: true, quoteStyle: "quote-tag" }
  );
  const writesAfterSeed = mock.writeCalls.length;
  const journalAfterSeed = mock.journalBlocks.length;

  const updatedEntry = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "db:upd:1",
    entryType: "HIGHLIGHT",
    text: "Original quote text",
    note: "Updated note text",
    chapter: "Chapter 1",
    locator: "Chapter 1, p. 12"
  });
  const existingBookNewEntry = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "db:new:1",
    entryType: "HIGHLIGHT",
    text: "Second highlight on existing DB book",
    chapter: "Chapter 2",
    locator: "Chapter 2, p. 25"
  });
  const tombstonedEntry = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "db:tomb:1",
    entryType: "HIGHLIGHT",
    text: "Should be skipped by tombstone",
    note: "Tombstone note"
  });
  const noteLessFilteredEntry = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "db:nonote:1",
    entryType: "HIGHLIGHT",
    text: "Should be skipped by onlyEntriesWithNotes"
  });
  const longText = "A".repeat(320);
  const newBookEntry1 = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "db:brandnew:1",
    entryType: "HIGHLIGHT",
    text: longText,
    note: "My long highlight note",
    chapter: "Intro",
    locator: "Intro, p. 1"
  });
  const newBookEntry2 = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "db:brandnew:2",
    entryType: "HIGHLIGHT",
    text: "Extra entry beyond cap",
    note: "Extra note"
  });

  const preview = await engine.syncPayloads(
    mock.api,
    [
      {
        book: ignoredBook,
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "db:ignored:1",
            entryType: "HIGHLIGHT",
            text: "Ignored highlight",
            note: "Ignored note"
          })
        ]
      },
      {
        book: existingBook,
        entries: [updatedEntry, existingBookNewEntry, tombstonedEntry]
      },
      {
        book: newBook,
        entries: [newBookEntry1, newBookEntry2]
      }
    ],
    {
      groupByChapter: true,
      quoteStyle: "quote-tag",
      linkNewHighlightsInJournal: true,
      skipDeletedEntries: true
    },
    {
      dryRun: true,
      ignoredBookIds: ["grimmory:book:ignored-db"],
      tombstoneSyncIds: ["db:tomb:1"]
    }
  );

  assert.equal(preview.dryRun, true);
  assert.equal(mock.writeCalls.length, writesAfterSeed, "dryRun must perform zero DB writes");
  assert.equal(mock.journalBlocks.length, journalAfterSeed, "dryRun must not write to journal");
  assert.equal(preview.ignoredBooksCount, 1);
  assert.equal(preview.skippedDeleted, 1);
  assert.equal(preview.updated, 1);
  assert.equal(preview.added, 3);
  assert.equal(preview.sampleNotes.length, 3, "sampleNotes must be capped at 3");

  assert.equal(preview.sampleNotes[0].bookTitle, "Existing DB Book");
  assert.equal(preview.sampleNotes[0].pageName, "Existing DB Book");
  assert.equal(preview.sampleNotes[0].isNewBook, false);
  assert.equal(preview.sampleNotes[0].isUpdate, true);
  assert.match(preview.sampleNotes[0].parentText, /Updated note text/);
  assert.equal(preview.sampleNotes[0].childText, "Original quote text");

  assert.equal(preview.sampleNotes[1].bookTitle, "Existing DB Book");
  assert.equal(preview.sampleNotes[1].isNewBook, false);
  assert.equal(preview.sampleNotes[1].isUpdate, false);
  assert.match(preview.sampleNotes[1].parentText, /Second highlight on existing DB book/);

  assert.equal(preview.sampleNotes[2].bookTitle, "Brand New DB Book");
  assert.equal(preview.sampleNotes[2].pageName, "Brand New DB Book");
  assert.equal(preview.sampleNotes[2].isNewBook, true);
  assert.equal(preview.sampleNotes[2].isUpdate, false);
  assert.equal(preview.sampleNotes[2].childText.length, 240);
  assert.ok(preview.sampleNotes[2].childText.endsWith("…"));

  // Ensure onlyEntriesWithNotes excludes noteless entries from sampleNotes
  const notesOnlyPreview = await engine.syncPayloads(
    mock.api,
    [{ book: newBook, entries: [noteLessFilteredEntry, newBookEntry2] }],
    { onlyEntriesWithNotes: true },
    { dryRun: true }
  );
  assert.equal(notesOnlyPreview.sampleNotes.length, 1);
  assert.match(notesOnlyPreview.sampleNotes[0].parentText, /Extra note/);
});

test("dryRun on Markdown graph performs zero writes and collects accurate sampleNotes with quote-tag", async () => {
  const mock = createMarkdownLogseqMock();
  const existingBook = model.normalizeBook({
    sourceId: "grimmory",
    externalBookId: "grimmory:book:md-existing",
    title: "MD Existing Book"
  });
  const seedEntry = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "md:upd:1",
    entryType: "HIGHLIGHT",
    text: "Markdown original quote",
    note: "Initial MD note",
    chapter: "Ch 1",
    locator: "Ch 1, p. 4"
  });

  // Real sync to seed existing MD book & entry
  const realStats = await engine.syncPayloads(
    mock.api,
    [{ book: existingBook, entries: [seedEntry] }],
    { groupByChapter: true, quoteStyle: "quote-tag" }
  );
  assert.deepEqual(realStats.sampleNotes, []);
  const propWritesAfterSeed = mock.propWrites.length;
  const pageCountAfterSeed = mock.pages.size;
  const blockCountAfterSeed = mock.blocks.size;
  const journalCountAfterSeed = mock.journalBlocks.length;

  const newMdBook = model.normalizeBook({
    sourceId: "grimmory",
    externalBookId: "grimmory:book:md-new",
    title: "MD Brand New Book"
  });
  const preview = await engine.syncPayloads(
    mock.api,
    [
      {
        book: existingBook,
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "md:upd:1",
            entryType: "HIGHLIGHT",
            text: "Markdown original quote",
            note: "Edited MD note",
            chapter: "Ch 1",
            locator: "Ch 1, p. 4"
          }),
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "md:new:1",
            entryType: "HIGHLIGHT",
            text: "Fresh MD highlight",
            chapter: "Ch 2",
            locator: "Ch 2, p. 9"
          })
        ]
      },
      {
        book: newMdBook,
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "md:brandnew:1",
            entryType: "HIGHLIGHT",
            text: "First highlight in new MD book",
            chapter: "Opening",
            locator: "Opening, p. 2"
          }),
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "md:brandnew:2",
            entryType: "HIGHLIGHT",
            text: "Fourth entry capped out"
          })
        ]
      }
    ],
    {
      groupByChapter: true,
      quoteStyle: "quote-tag",
      linkNewHighlightsInJournal: true
    },
    { dryRun: true }
  );

  assert.equal(preview.dryRun, true);
  assert.equal(mock.propWrites.length, propWritesAfterSeed, "MD dryRun must not write properties");
  assert.equal(mock.pages.size, pageCountAfterSeed, "MD dryRun must not create pages");
  assert.equal(mock.blocks.size, blockCountAfterSeed, "MD dryRun must not create blocks");
  assert.equal(mock.journalBlocks.length, journalCountAfterSeed, "MD dryRun must not touch journal");
  assert.equal(preview.updated, 1);
  assert.equal(preview.added, 3);
  assert.equal(preview.sampleNotes.length, 3);

  assert.equal(preview.sampleNotes[0].isNewBook, false);
  assert.equal(preview.sampleNotes[0].isUpdate, true);
  assert.match(preview.sampleNotes[0].parentText, /Edited MD note/);
  assert.match(preview.sampleNotes[0].childText, /#Quote/);
  assert.match(preview.sampleNotes[0].childText, /source:: \[\[MD Existing Book\]\]/);

  assert.equal(preview.sampleNotes[1].isNewBook, false);
  assert.equal(preview.sampleNotes[1].isUpdate, false);
  assert.match(preview.sampleNotes[1].parentText, /Fresh MD highlight/);
  assert.match(preview.sampleNotes[1].parentText, /#Quote/);

  assert.equal(preview.sampleNotes[2].bookTitle, "MD Brand New Book");
  assert.equal(preview.sampleNotes[2].pageName, "MD Brand New Book");
  assert.equal(preview.sampleNotes[2].isNewBook, true);
  assert.equal(preview.sampleNotes[2].isUpdate, false);
  assert.match(preview.sampleNotes[2].parentText, /First highlight in new MD book/);
  assert.match(preview.sampleNotes[2].parentText, /#Quote/);
  assert.match(preview.sampleNotes[2].parentText, /source:: \[\[MD Brand New Book\]\]/);
});

test("createReadOnlyLogseqProxy and dryRun support private fields, internal getters, and real LSPluginUser", async () => {

  // 1. Native ES #private fields and internal _baseInfo / settings getters
  class PrivateFieldLogseq {
    #app;
    #editor;
    #db;
    constructor() {
      this._baseInfo = { id: "private-test", settings: { bookTag: "Book" } };
      this.#app = {
        checkCurrentIsDbGraph: async () => true
      };
      this.#editor = {
        getAllTags: async () => [],
        getAllProperties: async () => [],
        getPage: async () => null,
        createPage: async () => {
          throw new Error("Should never be called");
        }
      };
      this.#db = {
        datascriptQuery: async () => []
      };
    }
    get baseInfo() {
      return this._baseInfo;
    }
    get settings() {
      return this.baseInfo?.settings;
    }
    get App() {
      return this.#app;
    }
    get Editor() {
      return this.#editor;
    }
    get DB() {
      return this.#db;
    }
  }

  const privateInstance = new PrivateFieldLogseq();
  const privateProxy = engine.createReadOnlyLogseqProxy(privateInstance);
  assert.deepEqual(privateProxy.baseInfo, { id: "private-test", settings: { bookTag: "Book" } });
  assert.deepEqual(privateProxy.settings, { bookTag: "Book" });
  assert.equal(await privateProxy.App.checkCurrentIsDbGraph(), true);
  assert.throws(() => privateProxy.Editor.createPage("X"), /Blocked write attempt during preview/);
  assert.throws(() => privateProxy.updateSettings({}), /Blocked write attempt during preview/);

  const privatePreview = await engine.syncPayloads(
    privateInstance,
    [
      {
        book: model.normalizeBook({
          sourceId: "grimmory",
          externalBookId: "grimmory:book:private-1",
          title: "Private Field Book"
        }),
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "priv:1",
            entryType: "HIGHLIGHT",
            text: "Quote from private field mock",
            note: "Note on private field mock"
          })
        ]
      }
    ],
    {},
    { dryRun: true }
  );
  assert.equal(privatePreview.dryRun, true);
  assert.equal(privatePreview.added, 1);
  assert.equal(privatePreview.sampleNotes.length, 1);

  // 2. Real @logseq/libs LSPluginUser loaded inside an isolated vm context
  const lsLibPath = path.join(__dirname, "..", "node_modules", "@logseq", "libs", "dist", "lsplugin.user.js");
  const lsLibCode = fs.readFileSync(lsLibPath, "utf8");
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Symbol,
    Proxy,
    Reflect,
    Promise,
    Error,
    TypeError,
    RegExp,
    navigator: { userAgent: "node", platform: "linux" },
    window: { __LSP__HOST__: null, addEventListener() {}, postMessage() {} }
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.window.window = sandbox.window;
  vm.runInNewContext(lsLibCode, sandbox, { filename: "lsplugin.user.js" });

  const realLogseq = sandbox.window.logseq;
  assert.ok(realLogseq, "Expected LSPluginUser instance on sandbox.window.logseq");
  realLogseq._baseInfo = { id: "logseq-reading-sync", settings: { bookTag: "Book" } };

  const calls = [];
  const allowedReadMethods = new Set([
    "checkCurrentIsDbGraph",
    "getAllTags",
    "getAllProperties",
    "getPage",
    "getProperty",
    "datascriptQuery",
    "datascript_query"
  ]);
  realLogseq._caller.callAsync = async (_type, payload) => {
    const method = payload && payload.method;
    calls.push({ tag: payload && payload.tag, method });
    assert.ok(allowedReadMethods.has(method), `Unexpected non-read RPC call during dryRun: ${String(method)}`);
    if (method === "checkCurrentIsDbGraph") return true;
    if (method === "getAllTags") return [];
    if (method === "getAllProperties") return [];
    if (method === "getPage") return null;
    if (method === "getProperty") return null;
    if (method === "datascriptQuery" || method === "datascript_query") return [];
    return null;
  };

  const realProxy = engine.createReadOnlyLogseqProxy(realLogseq);
  assert.deepEqual(realProxy.baseInfo, { id: "logseq-reading-sync", settings: { bookTag: "Book" } });
  assert.deepEqual(realProxy.settings, { bookTag: "Book" });
  assert.equal(await realProxy.App.checkCurrentIsDbGraph(), true);
  assert.throws(() => realProxy.Editor.createPage("X"), /Blocked write attempt during preview/);
  assert.throws(() => realProxy.App.pushState("page"), /Blocked write attempt during preview/);
  assert.throws(() => realProxy.DB.transact([]), /Blocked write attempt during preview/);
  assert.throws(() => realProxy.updateSettings({}), /Blocked write attempt during preview/);

  const realPreview = await engine.syncPayloads(
    realLogseq,
    [
      {
        book: model.normalizeBook({
          sourceId: "grimmory",
          externalBookId: "grimmory:book:real-1",
          title: "Real LSPluginUser Book"
        }),
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "real:1",
            entryType: "HIGHLIGHT",
            text: "Quote read safely through LSPluginUser proxy",
            note: "Note previewed safely"
          })
        ]
      }
    ],
    {},
    { dryRun: true }
  );
  assert.equal(realPreview.dryRun, true);
  assert.equal(realPreview.errors.length, 0);
  assert.equal(realPreview.added, 1);
  assert.equal(realPreview.sampleNotes.length, 1);
  assert.equal(realPreview.sampleNotes[0].bookTitle, "Real LSPluginUser Book");
  assert.ok(calls.length > 0, "Expected read RPC calls through real LSPluginUser");
});

// ---------------------------------------------------------------------------
// Phase 2: Graph Writer, Parity Suite, Scale Test & Deterministic Fuzz Tests
// ---------------------------------------------------------------------------

test("createGraphWriter insertBatchBlock uses native method when available and falls back sequentially otherwise", async () => {
  // 1. Native Editor.insertBatchBlock path
  const nativeCalls = [];
  const nativeApi = {
    Editor: {
      async insertBatchBlock(srcBlock, batch, opts) {
        nativeCalls.push({ srcBlock, batch, opts });
        return [{ uuid: "native-1" }];
      },
      async insertBlock() {
        throw new Error("Should not fall back when insertBatchBlock is present");
      }
    }
  };
  const nativeWriter = createGraphWriter(nativeApi, true);
  assert.equal(nativeWriter.isDbGraph, true);
  const nativeRes = await nativeWriter.insertBatchBlock(
    "parent-1",
    [{ content: "Hello" }],
    { sibling: false }
  );
  assert.deepEqual(nativeRes, [{ uuid: "native-1" }]);
  assert.equal(nativeCalls.length, 1);
  assert.equal(nativeCalls[0].srcBlock, "parent-1");

  // 2. Fallback sequential insertBlock path (children + properties + sibling ordering)
  let seq = 1;
  const inserted = [];
  const propWrites = [];
  const fallbackApi = {
    Editor: {
      async insertBlock(targetUuid, content, opts) {
        const blk = { uuid: `seq-${seq++}`, targetUuid, content, opts };
        inserted.push(blk);
        return { ...blk };
      },
      async upsertBlockProperty(uuid, key, value) {
        propWrites.push({ uuid, key, value });
      }
    }
  };
  const fallbackWriter = createGraphWriter(fallbackApi, false);
  assert.equal(fallbackWriter.isDbGraph, false);

  const batchRes = await fallbackWriter.insertBatchBlock(
    "sec-1",
    [
      {
        content: "Parent A",
        properties: { "reading-sync-id": "a1" },
        children: [{ content: "Child A1" }]
      },
      { content: "Parent B" }
    ],
    { sibling: false }
  );
  assert.equal(batchRes.length, 2);
  assert.equal(batchRes[0].content, "Parent A");
  assert.equal(batchRes[0].children[0].content, "Child A1");
  assert.equal(batchRes[1].content, "Parent B");
  assert.deepEqual(propWrites, [{ uuid: "seq-1", key: "reading-sync-id", value: "a1" }]);

  // 3. Sibling chaining keeps natural order [X, Y, Z]
  inserted.length = 0;
  const sibRes = await fallbackWriter.insertBatchBlock(
    "anchor-0",
    [{ content: "X" }, { content: "Y" }, { content: "Z" }],
    { sibling: true, before: false }
  );
  assert.deepEqual(sibRes.map((b) => b.content), ["X", "Y", "Z"]);
  assert.equal(inserted[0].targetUuid, "anchor-0");
  assert.equal(inserted[1].targetUuid, inserted[0].uuid);
  assert.equal(inserted[2].targetUuid, inserted[1].uuid);

  // 4. Before=true inserts in reverse so natural order is preserved
  inserted.length = 0;
  const beforeRes = await fallbackWriter.insertBatchBlock(
    "sec-before",
    [{ content: "First" }, { content: "Second" }],
    { sibling: false, before: true }
  );
  assert.deepEqual(beforeRes.map((b) => b.content), ["First", "Second"]);
  assert.equal(inserted[0].content, "Second");
  assert.equal(inserted[1].content, "First");

  // 5. Preview proxy blocks insertBatchBlock through createGraphWriter
  const proxy = engine.createReadOnlyLogseqProxy(nativeApi);
  const proxyWriter = createGraphWriter(proxy, true);
  await assert.rejects(
    () => proxyWriter.insertBatchBlock("parent-1", [{ content: "Blocked" }], { sibling: false }),
    /Blocked write attempt during preview:.*Editor\.insertBatchBlock/
  );
});

test("prefetchGlobalDbSyncIdMap narrows pull attributes by excluding :block/content", async () => {
  const mock = createStrictDbLogseqMock(makeLegacyDemoPreset());
  const globalQueries = [];
  const origQuery = mock.api.DB.datascriptQuery;
  mock.api.DB.datascriptQuery = async (query, ...args) => {
    const q = String(query || "");
    if (q.includes(":where [?b :plugin.property.logseq-reading-sync/reading-sync-id _]") ||
        q.includes(":where [?b :reading-sync-id _]")) {
      globalQueries.push(q);
    }
    return origQuery(query, ...args);
  };

  await engine.syncPayloads(
    mock.api,
    [
      {
        book: model.normalizeBook({
          sourceId: "grimmory",
          externalBookId: "grimmory:book:narrow",
          title: "Narrow Pull Book"
        }),
        entries: [
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: "narrow:1",
            entryType: "HIGHLIGHT",
            text: "Small pull spec test"
          })
        ]
      }
    ],
    {}
  );

  assert.ok(globalQueries.length >= 1, "Expected at least one global DB prefetch query");
  for (const q of globalQueries) {
    assert.ok(q.includes(":db/id"), "Expected :db/id in global pull");
    assert.ok(q.includes(":block/uuid"), "Expected :block/uuid in global pull");
    assert.ok(q.includes(":block/title"), "Expected :block/title in global pull");
    assert.ok(q.includes(":block/name"), "Expected :block/name in global pull");
    assert.ok(q.includes(":block/properties"), "Expected :block/properties in global pull");
    assert.equal(q.includes(":block/content"), false, "Expected heavy :block/content omitted from global pull");
  }
});

test("Markdown prefetch falls back cleanly to targeted lookup when single-pass query throws", async () => {
  const md = createMarkdownLogseqMock();
  const book = model.normalizeBook({
    sourceId: "grimmory",
    externalBookId: "grimmory:book:md-fallback",
    title: "MD Fallback Book"
  });
  const entry = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "md-fb:1",
    entryType: "NOTE",
    note: "Moved fallback note",
    text: "Quote"
  });

  await engine.syncPayloads(md.api, [{ book, entries: [entry] }], {});
  const otherPage = await md.api.Editor.createPage("Other Fallback Page");
  const blk = Array.from(md.blocks.values()).find((b) => b.content.includes("Moved fallback note"));
  assert.ok(blk);
  blk.parentUuid = otherPage.uuid;

  const origQuery = md.api.DB.datascriptQuery;
  let unparamThrows = 0;
  let targetedCalls = 0;
  md.api.DB.datascriptQuery = async (query, target) => {
    const q = String(query || "");
    if (!q.includes(":in $ ?target")) {
      unparamThrows++;
      throw new Error("Unsupported unparameterized query syntax");
    }
    targetedCalls++;
    return origQuery(query, target);
  };

  const s2 = await engine.syncPayloads(md.api, [{ book, entries: [entry] }], {});
  assert.ok(unparamThrows >= 1);
  assert.ok(targetedCalls >= 1);
  assert.equal(s2.added, 0);
  assert.equal(s2.unchanged, 1);
  assert.equal(s2.errors.length, 0);
});

// Parameterized DB vs. Markdown parity suite
for (const graphKind of ["db", "markdown"]) {
  test(`DB vs. Markdown parity (${graphKind}): fresh import, idempotency, update, local edit, tombstone, hostile macros, dryRun + prefetchedState`, async () => {
    let api;
    let getWriteCount;
    let getBlockTextBySyncId;
    let editBlockLocally;
    let getQueryCount;
    let resetQueryCount;

    if (graphKind === "db") {
      const mock = createStrictDbLogseqMock(makeLegacyDemoPreset());
      let queries = 0;
      const origQuery = mock.api.DB.datascriptQuery;
      mock.api.DB.datascriptQuery = async (q, ...args) => {
        queries++;
        return origQuery(q, ...args);
      };
      api = mock.api;
      getWriteCount = () => mock.writeCalls.length;
      getQueryCount = () => queries;
      resetQueryCount = () => {
        queries = 0;
      };
      getBlockTextBySyncId = (sid) => {
        const refId = Array.from(mock.entitiesById.values()).find(
          (e) => e.kind === "ref-value" && e.title === sid
        )?.id;
        for (const b of mock.blocks.values()) {
          const val = b.properties["plugin.property.logseq-reading-sync/reading-sync-id"];
          if (val === sid || (val && val["db/id"] === refId)) {
            return b.title;
          }
        }
        return "";
      };
      editBlockLocally = (sid, newText) => {
        const refId = Array.from(mock.entitiesById.values()).find(
          (e) => e.kind === "ref-value" && e.title === sid
        )?.id;
        for (const b of mock.blocks.values()) {
          const val = b.properties["plugin.property.logseq-reading-sync/reading-sync-id"];
          if (val === sid || (val && val["db/id"] === refId)) {
            b.title = newText;
            b.content = newText;
            return;
          }
        }
        throw new Error(`Block not found for ${sid}`);
      };
    } else {
      const mock = createMarkdownLogseqMock();
      let queries = 0;
      const origQuery = mock.api.DB.datascriptQuery;
      mock.api.DB.datascriptQuery = async (q, ...args) => {
        queries++;
        return origQuery(q, ...args);
      };
      api = mock.api;
      getWriteCount = () => mock.propWrites.length + mock.pages.size + mock.blocks.size;
      getQueryCount = () => queries;
      resetQueryCount = () => {
        queries = 0;
      };
      getBlockTextBySyncId = (sid) => {
        for (const b of mock.blocks.values()) {
          if (b["preBlock?"] === true) continue;
          if (b.properties?.["reading-sync-id"] === sid || String(b.content || "").includes(`reading-sync-id:: ${sid}`)) {
            return b.content;
          }
        }
        return "";
      };
      editBlockLocally = (sid, newText) => {
        for (const b of mock.blocks.values()) {
          if (b["preBlock?"] === true) continue;
          if (b.properties?.["reading-sync-id"] === sid || String(b.content || "").includes(`reading-sync-id:: ${sid}`)) {
            const propLines = String(b.content || "")
              .split("\n")
              .filter((l) => /^reading-sync-/i.test(l));
            b.content = [newText, ...propLines].join("\n");
            b.title = b.content;
            return;
          }
        }
        throw new Error(`Block not found for ${sid}`);
      };
    }

    const settings = {
      syncSectionHeading: "Synced Highlights",
      entryLayout: "note-first",
      updateEditedEntries: true,
      skipDeletedEntries: true
    };
    const book = model.normalizeBook({
      sourceId: "grimmory",
      externalBookId: "grimmory:book:parity",
      title: "Parity Book",
      authors: ["Ursula K. Le Guin"],
      year: "1969"
    });
    const macroText = "Hostile {{renderer :foo}} {{embed ((abc-123))}} [click](javascript:alert(1))";
    const v1Entries = [
      model.normalizeEntry({
        sourceId: "grimmory",
        syncId: "parity:1",
        entryType: "NOTE",
        note: "Note 1",
        text: "Quote 1"
      }),
      model.normalizeEntry({
        sourceId: "grimmory",
        syncId: "parity:2",
        entryType: "NOTE",
        note: "Note 2",
        text: "Quote 2"
      }),
      model.normalizeEntry({
        sourceId: "grimmory",
        syncId: "parity:macro",
        entryType: "HIGHLIGHT",
        text: macroText
      })
    ];

    // 1. dryRun: zero writes and returns reusable prefetchedState
    const writesBeforePreview = getWriteCount();
    const preview1 = await engine.syncPayloads(
      api,
      [{ book, entries: v1Entries }],
      settings,
      { dryRun: true }
    );
    assert.equal(getWriteCount(), writesBeforePreview, `${graphKind}: dryRun must perform zero writes`);
    assert.equal(preview1.added, 3);
    assert.equal(preview1.createdBlocksTotal, 0);
    assert.deepEqual(preview1.createdBlocks, []);
    assert.ok(preview1.prefetchedState, `${graphKind}: dryRun must return prefetchedState`);
    assert.equal(preview1.prefetchedState.isDbGraph, graphKind === "db");
    assert.ok(preview1.prefetchedState.schema);

    // 2. Confirm reusing prefetchedState: fresh import without re-running global prefetch queries
    resetQueryCount();
    const s1 = await engine.syncPayloads(
      api,
      [{ book, entries: v1Entries }],
      settings,
      { prefetchedState: preview1.prefetchedState }
    );
    assert.equal(s1.added, 3);
    assert.equal(s1.errors.length, 0);
    assert.equal(s1.createdBlocksTotal, 3);
    assert.equal(s1.createdBlocks.length, 3);
    assert.ok(s1.createdBlocks.every((c) => c.bookTitle === "Parity Book" && c.uuid && c.syncId && c.entryType));
    if (graphKind === "markdown") {
      assert.equal(getQueryCount(), 0, "Markdown confirm with prefetchedState must execute 0 datascript queries");
    } else {
      // Fresh DB legacy preset already has tracking props + Book tag, so confirm runs 0 prefetch queries
      assert.equal(getQueryCount(), 0, "DB confirm with prefetchedState must execute 0 datascript queries");
    }

    // Hostile macro text stored safely neutralized in both graph modes
    const macroStored = getBlockTextBySyncId("parity:macro");
    assert.ok(macroStored.includes("Hostile"), `${graphKind}: macro entry must be written`);
    assert.equal(macroStored.includes("{{embed"), false, `${graphKind}: {{embed must be neutralized`);
    assert.equal(macroStored.includes("javascript:"), false, `${graphKind}: javascript: must be neutralized`);

    // 3. Idempotent re-sync
    const s2 = await engine.syncPayloads(api, [{ book, entries: v1Entries }], settings);
    assert.equal(s2.added, 0);
    assert.equal(s2.updated, 0);
    assert.equal(s2.unchanged, 3);
    assert.equal(s2.createdBlocksTotal, 0);

    // 4. Local edit on parity:2 + remote updates on parity:1 and parity:2 + tombstoned parity:tomb
    editBlockLocally("parity:2", "User local annotation");
    const v2Entries = [
      model.normalizeEntry({
        sourceId: "grimmory",
        syncId: "parity:1",
        entryType: "NOTE",
        note: "Note 1 remote update",
        text: "Quote 1"
      }),
      model.normalizeEntry({
        sourceId: "grimmory",
        syncId: "parity:2",
        entryType: "NOTE",
        note: "Note 2 remote update",
        text: "Quote 2"
      }),
      model.normalizeEntry({
        sourceId: "grimmory",
        syncId: "parity:tomb",
        entryType: "HIGHLIGHT",
        text: "Deleted by user"
      }),
      v1Entries[2]
    ];
    const s3 = await engine.syncPayloads(
      api,
      [{ book, entries: v2Entries }],
      settings,
      { tombstoneSyncIds: new Set(["parity:tomb"]) }
    );
    assert.equal(s3.added, 0);
    assert.equal(s3.updated, 1);
    assert.equal(s3.skippedLocalEdit, 1);
    assert.equal(s3.skippedDeleted, 1);
    assert.equal(s3.unchanged, 1);
    assert.ok(getBlockTextBySyncId("parity:1").includes("Note 1 remote update"));
    assert.ok(getBlockTextBySyncId("parity:2").includes("User local annotation"));
  });
}

test("Scale test: fresh DB dryRun prefetchedState still creates missing schema on Confirm", async () => {
  const freshMock = createStrictDbLogseqMock({ tags: [], properties: [] });
  const payloads = [
    {
      book: model.normalizeBook({
        sourceId: "grimmory",
        externalBookId: "grimmory:book:fresh-confirm",
        title: "Fresh Confirm Book"
      }),
      entries: [
        model.normalizeEntry({
          sourceId: "grimmory",
          syncId: "fc:1",
          entryType: "HIGHLIGHT",
          text: "First highlight"
        })
      ]
    }
  ];

  const preview = await engine.syncPayloads(freshMock.api, payloads, {}, { dryRun: true });
  assert.equal(freshMock.writeCalls.length, 0);
  assert.ok(preview.prefetchedState);

  const real = await engine.syncPayloads(
    freshMock.api,
    payloads,
    {},
    { prefetchedState: preview.prefetchedState }
  );
  assert.equal(real.added, 1);
  assert.equal(real.createdBlocksTotal, 1);
  assert.equal(real.errors.length, 0);
  // Tracking props and Book tag were created during Confirm
  assert.ok(freshMock.createdProps.some((p) => p.key === "reading-sync-id"));
  assert.ok(freshMock.createdTags.includes("Book"));
});

function createFastIndexedMock(isDbGraph) {
  let nextId = 1;
  let queryCount = 0;
  const pagesByUuid = new Map();
  const pagesByName = new Map();
  const blocksByUuid = new Map();
  const childrenByParent = new Map();
  const properties = isDbGraph
    ? [
        ["reading-sync-id", "plugin.property.logseq-reading-sync/reading-sync-id"],
        ["reading-sync-hash", "plugin.property.logseq-reading-sync/reading-sync-hash"],
        ["reading-sync-rendered-hash", "plugin.property.logseq-reading-sync/reading-sync-rendered-hash"],
        ["reading-sync-role", "plugin.property.logseq-reading-sync/reading-sync-role"]
      ].map(([title, ident]) => ({
        id: nextId++,
        uuid: `prop-${title}`,
        title,
        "block/title": title,
        ident,
        "db/ident": `:${ident}`,
        type: "property",
        "logseq.property/type": "string",
        "db/cardinality": "db.cardinality/one",
        "db/valueType": "db.type/string"
      }))
    : [];
  const tags = isDbGraph
    ? [{ id: nextId++, uuid: "tag-book", title: "Book", "block/title": "Book", ident: "user.class/Book", "db/ident": ":user.class/Book" }]
    : [];

  function addChild(parentUuid, blk) {
    let list = childrenByParent.get(parentUuid);
    if (!list) {
      list = [];
      childrenByParent.set(parentUuid, list);
    }
    list.push(blk);
  }

  const api = {
    baseInfo: { id: PLUGIN_ID },
    App: { async checkCurrentIsDbGraph() { return isDbGraph; } },
    DB: {
      async datascriptQuery(query) {
        queryCount++;
        const q = String(query || "");
        if (isDbGraph && q.includes(":logseq.class/Property")) {
          return properties.map((p) => [p]);
        }
        return [];
      }
    },
    Editor: {
      async getAllTags() { return tags; },
      async getAllProperties() { return properties; },
      async getAllPages() { return Array.from(pagesByUuid.values()); },
      async getPage(nameOrUuid) {
        return pagesByUuid.get(nameOrUuid) || pagesByName.get(String(nameOrUuid || "").toLowerCase()) || null;
      },
      async createPage(name, initialProps) {
        const id = nextId++;
        const page = {
          id,
          "db/id": id,
          uuid: `p-${id}`,
          title: name,
          name: name.toLowerCase(),
          properties: { ...(initialProps || {}) },
          tags: []
        };
        pagesByUuid.set(page.uuid, page);
        pagesByName.set(page.name, page);
        return page;
      },
      async addBlockTag(uuid, tagId) {
        const p = pagesByUuid.get(uuid);
        if (p) p.tags.push(tagId);
      },
      async getPageProperties(uuidOrName) {
        const p = pagesByUuid.get(uuidOrName) || pagesByName.get(String(uuidOrName || "").toLowerCase());
        return p ? p.properties : {};
      },
      async getPageBlocksTree(pageUuid) {
        return childrenByParent.get(pageUuid) || [];
      },
      async getBlock(uuid) {
        return blocksByUuid.get(uuid) || null;
      },
      async getBlockProperties(uuid) {
        return blocksByUuid.get(uuid)?.properties || {};
      },
      async upsertBlockProperty(uuid, key, value) {
        const target = pagesByUuid.get(uuid) || blocksByUuid.get(uuid);
        if (target) {
          target.properties = target.properties || {};
          target.properties[key] = value;
        }
      },
      async appendBlockInPage(pageUuid, content) {
        const id = nextId++;
        const blk = { id, uuid: `b-${id}`, parentUuid: pageUuid, title: content, content, properties: {}, children: [] };
        blocksByUuid.set(blk.uuid, blk);
        addChild(pageUuid, blk);
        return blk;
      },
      async insertBlock(targetUuid, content, insOpts) {
        const id = nextId++;
        const parentUuid = insOpts && insOpts.sibling === false ? targetUuid : blocksByUuid.get(targetUuid)?.parentUuid || targetUuid;
        const blk = { id, uuid: `b-${id}`, parentUuid, title: content, content, properties: {}, children: [] };
        blocksByUuid.set(blk.uuid, blk);
        addChild(parentUuid, blk);
        return blk;
      },
      async updateBlock(uuid, content) {
        const blk = blocksByUuid.get(uuid);
        if (blk) {
          blk.title = content;
          blk.content = content;
        }
      }
    }
  };

  return { api, getQueryCount: () => queryCount, pagesByUuid, blocksByUuid };
}

for (const isDbGraph of [true, false]) {
  test(`Scale test (${isDbGraph ? "DB" : "Markdown"}): 1,000 books x 20 highlights = 20,000 highlights with O(1) queries and capped createdBlocks`, async () => {
    const fast = createFastIndexedMock(isDbGraph);
    const payloads = [];
    for (let b = 0; b < 1000; b++) {
      const entries = [];
      for (let h = 0; h < 20; h++) {
        entries.push(
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: `scale:b${b}:h${h}`,
            entryType: h % 5 === 0 ? "NOTE" : "HIGHLIGHT",
            text: `Highlight text ${b}-${h}`,
            note: h % 5 === 0 ? `Note ${b}-${h}` : ""
          })
        );
      }
      payloads.push({
        book: model.normalizeBook({
          sourceId: "grimmory",
          externalBookId: `grimmory:book:scale-${b}`,
          title: `Scale Book ${b}`
        }),
        entries
      });
    }

    const start = Date.now();
    const stats = await engine.syncPayloads(fast.api, payloads, { syncSectionHeading: "Synced Highlights" });
    const elapsedMs = Date.now() - start;

    assert.equal(stats.errors.length, 0);
    assert.equal(stats.booksProcessed, 1000);
    assert.equal(stats.added, 20000);
    assert.equal(stats.createdBlocksTotal, 20000);
    assert.equal(stats.createdBlocks.length, 500, "createdBlocks must be capped at 500 entries");
    assert.ok(fast.getQueryCount() <= 10, `Expected O(1) datascript queries, got ${fast.getQueryCount()}`);
    assert.ok(elapsedMs < 15000, `Scale test took too long: ${elapsedMs}ms`);
  });
}

function makeSeededPrng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function shuffleWithPrng(arr, rand) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

test("Deterministic property/fuzz: idempotency, dedupe-key stability across re-ordering, and malformed entry resilience", async () => {
  const rand = makeSeededPrng(0x51a7c0de);
  const layouts = ["note-first", "quote-first", "flat"];

  for (let trial = 0; trial < 5; trial++) {
    const layout = layouts[trial % layouts.length];
    const settings = { syncSectionHeading: "Synced Highlights", entryLayout: layout };
    const bookCount = 2 + Math.floor(rand() * 3);
    const payloads = [];

    for (let b = 0; b < bookCount; b++) {
      const entryCount = 4 + Math.floor(rand() * 8);
      const entries = [];
      for (let e = 0; e < entryCount; e++) {
        const hasNote = rand() > 0.5;
        entries.push(
          model.normalizeEntry({
            sourceId: "grimmory",
            syncId: `fuzz:t${trial}:b${b}:e${e}`,
            entryType: hasNote ? "NOTE" : "HIGHLIGHT",
            text: `Text ${trial}-${b}-${e}`,
            note: hasNote ? `Note ${trial}-${b}-${e}` : "",
            locator: rand() > 0.4 ? `Ch ${1 + Math.floor(rand() * 5)}` : ""
          })
        );
      }
      // Inject intentional duplicates with same syncId
      if (entries.length > 1) entries.push(entries[0]);
      payloads.push({
        book: model.normalizeBook({
          sourceId: "grimmory",
          externalBookId: `grimmory:book:fuzz-${trial}-${b}`,
          title: `Fuzz Book ${trial}-${b}`
        }),
        entries: shuffleWithPrng(entries, rand)
      });
    }

    // 1. Idempotency: sync twice == sync once
    const mock = createStrictDbLogseqMock(makeLegacyDemoPreset());
    const s1 = await engine.syncPayloads(mock.api, payloads, settings);
    assert.equal(s1.errors.length, 0);
    const pageCount1 = mock.pages.size;
    const blockCount1 = mock.blocks.size;

    const s2 = await engine.syncPayloads(mock.api, payloads, settings);
    assert.equal(s2.added, 0);
    assert.equal(s2.updated, 0);
    assert.equal(s2.unchanged, s1.added);
    assert.equal(mock.pages.size, pageCount1);
    assert.equal(mock.blocks.size, blockCount1);

    // 2. Dedupe-key stability across re-ordering (both entry order & book order)
    const reordered = shuffleWithPrng(
      payloads.map((p) => ({ book: p.book, entries: shuffleWithPrng(p.entries, rand) })),
      rand
    );
    const s3 = await engine.syncPayloads(mock.api, reordered, settings);
    assert.equal(s3.added, 0);
    assert.equal(s3.updated, 0);
    assert.equal(s3.unchanged, s1.added);
    assert.deepEqual(
      new Set(s3.syncedEntryIds),
      new Set(s1.syncedEntryIds)
    );
  }

  // 3. Malformed / empty entries never crash sync engine on either DB or Markdown graphs
  const weirdPayloads = [
    null,
    undefined,
    {},
    { book: null, entries: [] },
    {
      book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "grimmory:book:weird", title: "" }),
      entries: [
        null,
        undefined,
        {},
        { syncId: "", text: "", note: "" },
        { syncId: "weird:1", text: 12345, note: null, locator: undefined, entryType: "" },
        model.normalizeEntry({ sourceId: "grimmory", syncId: "weird:2", text: "   \n\t  " })
      ]
    }
  ];
  for (const mockApi of [createStrictDbLogseqMock(makeLegacyDemoPreset()).api, createMarkdownLogseqMock().api]) {
    const res = await engine.syncPayloads(mockApi, weirdPayloads, {});
    assert.equal(res.errors.length, 0);
  }
});
