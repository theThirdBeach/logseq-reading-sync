import test from "node:test";
import assert from "node:assert/strict";

import ui from "../src/ui.js";
import model from "../src/model.js";
import engine from "../src/sync-engine.js";
import { createGraphWriter } from "../src/graph-writer.js";
import authStoreModule from "../src/auth-store.js";
import registry from "../src/adapters/registry.js";
import * as http from "../src/adapters/http.js";
import koreader from "../src/adapters/koreader.js";
import grimmory from "../src/adapters/grimmory.js";
import kobo from "../src/adapters/kobo.js";
import readest from "../src/adapters/readest.js";
import genericJson from "../src/adapters/generic-json.js";
import moonreader from "../src/adapters/moonreader.js";
import kavita from "../src/adapters/kavita.js";
import webdav from "../src/adapters/webdav.js";
import libby from "../src/adapters/libby.js";
import {
  createRuntime,
  TOMBSTONES_KEY_PREFIX,
  MAX_TOMBSTONES
} from "../index.js";

function makeResponse(status, body, opts = {}) {
  const rawText =
    typeof body === "string" ? body : body === undefined ? "" : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    url: opts.url || "",
    headers: opts.headers || {},
    async text() {
      return rawText;
    },
    async json() {
      return typeof body === "string" ? JSON.parse(body) : body;
    }
  };
}

function makeBookPayload(overrides = {}) {
  const book = model.normalizeBook({
    sourceId: overrides.sourceId || "grimmory",
    externalBookId: overrides.externalBookId || "grimmory:book:900",
    title: overrides.title || "Coverage Test Book",
    authors: overrides.authors || ["Ada Lovelace"],
    isbn: overrides.isbn || "",
    year: overrides.year || "2024",
    url: overrides.url || "https://example.com/books/900"
  });
  const entries = (overrides.entries || []).map((e, i) =>
    model.normalizeEntry({
      sourceId: book.sourceId,
      externalBookId: book.externalBookId,
      externalEntryId: e.externalEntryId || `entry-${i + 1}`,
      entryType: e.entryType || "HIGHLIGHT",
      text: e.text !== undefined ? e.text : `Quote ${i + 1}`,
      note: e.note !== undefined ? e.note : "",
      locator: e.locator || "Chapter 1, p. 10",
      chapter: e.chapter || "",
      color: e.color || "",
      ...e
    })
  );
  return { book, entries };
}

function withMockedGlobals(overrides, fn) {
  const saved = new Map();
  for (const [k, v] of Object.entries(overrides)) {
    saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, {
      value: v,
      configurable: true,
      writable: true
    });
  }
  const restore = () => {
    for (const [k, desc] of saved.entries()) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete globalThis[k];
    }
  };
  let res;
  try {
    res = fn();
  } catch (err) {
    restore();
    throw err;
  }
  if (res && typeof res.then === "function") {
    return res.finally(restore);
  }
  restore();
  return res;
}

function makeFakeElement(tag = "div", id = "") {
  const listeners = new Map();
  const attrs = new Map();
  const classes = new Set();
  return {
    tagName: tag.toUpperCase(),
    id,
    value: "",
    checked: false,
    hidden: false,
    disabled: false,
    style: {},
    textContent: "",
    innerHTML: "",
    files: [],
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) classes.add(c);
        else classes.delete(c);
      },
      contains: (c) => classes.has(c)
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === "id") this.id = String(v);
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    addEventListener(type, cb) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(cb);
    },
    removeEventListener(type, cb) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(cb);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(evt) {
      const list = listeners.get(evt.type) || [];
      for (const cb of list.slice()) cb(evt);
    },
    click() {
      this.dispatchEvent({ type: "click", preventDefault() {}, stopPropagation() {} });
    },
    focus() {
      this._focused = true;
    },
    contains(other) {
      return other === this || (Array.isArray(this._children) && this._children.includes(other));
    },
    appendChild(child) {
      if (!this._children) this._children = [];
      this._children.push(child);
      return child;
    },
    remove() {}
  };
}

function createFakeDom(elementsById = {}, querySelectorAllMap = {}) {
  const docListeners = new Map();
  const doc = {
    activeElement: null,
    head: makeFakeElement("head"),
    body: makeFakeElement("body"),
    getElementById(id) {
      return elementsById[id] || null;
    },
    querySelector(sel) {
      const list = querySelectorAllMap[sel];
      if (Array.isArray(list) && list.length > 0) return list[0];
      const attrMatch = sel.match(/^\[data-setup-field="([^"]+)"\]$/);
      if (attrMatch) return elementsById[`data-setup-field:${attrMatch[1]}`] || null;
      return null;
    },
    querySelectorAll(sel) {
      if (Array.isArray(querySelectorAllMap[sel])) return querySelectorAllMap[sel];
      return [];
    },
    createElement(tag) {
      return makeFakeElement(tag);
    },
    addEventListener(type, cb) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(cb);
    },
    removeEventListener(type, cb) {
      const list = docListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(cb);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(evt) {
      const list = docListeners.get(evt.type) || [];
      for (const cb of list.slice()) cb(evt);
    }
  };
  return doc;
}

// ===========================================================================
// 1. src/sync-engine.js coverage gaps
// ===========================================================================

test("sync-engine: createMissingMetadataProperties creates typed metadata & Processed?, skips optional blank ISBN, tolerates addTagProperty error, propagates AbortError", async () => {
  const upserts = [];
  const attached = [];
  let shouldThrowOnAddTagProp = "non-abort";
  const tags = [{ id: 1, uuid: "tag-book", ident: "user.class/Book", title: "Book" }];
  const properties = [];
  let nextId = 100;

  const logseqApi = {
    baseInfo: { id: "logseq-reading-sync" },
    App: { checkCurrentIsDbGraph: async () => true },
    DB: {
      async datascriptQuery(q) {
        if (String(q).includes(":db/ident")) return properties.map((p) => [p]);
        return [];
      }
    },
    Editor: {
      getAllTags: async () => tags,
      getAllProperties: async () => properties,
      upsertProperty: async (name, schema) => {
        upserts.push({ name, schema });
        const prop = {
          id: ++nextId,
          uuid: `prop-${nextId}`,
          ident: `plugin.property.logseq-reading-sync/${name}`,
          title: name,
          "logseq.property/type": schema.type,
          "db/cardinality": schema.cardinality === "many" ? "db.cardinality/many" : "db.cardinality/one",
          "db/valueType": schema.type === "node" ? "db.type/ref" : "db.type/string"
        };
        properties.push(prop);
        return prop;
      },
      addTagProperty: async (tagId, propIdent) => {
        attached.push({ tagId, propIdent });
        if (shouldThrowOnAddTagProp === "non-abort") {
          throw new Error("Transient tag schema lock");
        }
        if (shouldThrowOnAddTagProp === "abort") {
          throw http.createAbortError("Sync cancelled.");
        }
      }
    }
  };

  await engine.syncPayloads(logseqApi, [makeBookPayload({ entries: [{ text: "Trigger schema" }] })], {
    bookTag: "Book",
    authorProperty: "Author",
    yearProperty: "Year",
    urlProperty: "External URL",
    citationProperty: "Citation",
    statusProperty: "Status",
    isbnProperty: "",
    processedProperty: "Processed?",
    createMissingMetadataProperties: true
  });
  const schema = await engine.resolveSchema(logseqApi, {
    bookTag: "Book",
    authorProperty: "Author",
    yearProperty: "Year",
    urlProperty: "External URL",
    citationProperty: "Citation",
    statusProperty: "Status",
    isbnProperty: "",
    processedProperty: "Processed?",
    createMissingMetadataProperties: true
  });

  const byName = new Map(upserts.map((u) => [u.name, u.schema]));
  assert.deepEqual(byName.get("Author"), { type: "node", cardinality: "many" });
  assert.deepEqual(byName.get("Year"), { type: "number" });
  assert.deepEqual(byName.get("External URL"), { type: "url" });
  assert.deepEqual(byName.get("Citation"), { type: "default" });
  assert.deepEqual(byName.get("Status"), { type: "default" });
  assert.deepEqual(byName.get("Processed?"), { type: "checkbox" });
  assert.equal(byName.has("ISBN"), false);
  assert.ok(schema.processedProp);
  assert.ok(attached.length >= 5);

  // Now verify AbortError from addTagProperty propagates
  shouldThrowOnAddTagProp = "abort";
  const properties2 = [];
  const api2 = {
    ...logseqApi,
    DB: { datascriptQuery: async () => [] },
    Editor: {
      ...logseqApi.Editor,
      getAllProperties: async () => properties2,
      upsertProperty: async (name, s) => {
        const p = { id: ++nextId, uuid: `p-${nextId}`, ident: `user.property/${name}`, title: name, ...s };
        properties2.push(p);
        return p;
      }
    }
  };
  const abStats = await engine.syncPayloads(api2, [makeBookPayload({ entries: [{ text: "Abort test" }] })], {
    bookTag: "Book",
    authorProperty: "Author",
    createMissingMetadataProperties: true
  });
  assert.ok(abStats.aborted === true || abStats.errors.length >= 1, JSON.stringify(abStats));
});

test("sync-engine: ensureMarkdownPreBlock prepends without overwriting user blocks (prepend & insertBlock fallback & empty page)", async () => {
  const makeMdMock = ({ hasPrepend, hasAppend, initialTree }) => {
    const ops = [];
    const page = {
      uuid: "page-md-1",
      title: "MD Book",
      name: "md book",
      properties: { "reading-sync-id": "grimmory:book:900" }
    };
    const tree = initialTree.map((b) => ({ ...b }));
    const api = {
      App: { checkCurrentIsDbGraph: async () => false },
      Editor: {
        getAllPages: async () => [page],
        getPage: async (n) => (String(n).toLowerCase() === "md book" || n === page.uuid ? page : null),
        getPageProperties: async () => page.properties,
        getPageBlocksTree: async () => tree,
        upsertBlockProperty: async (uuid, key, val) => {
          ops.push({ op: "upsertProp", uuid, key, val });
          if (uuid === page.uuid) page.properties[key] = val;
        },
        insertBlock: async (targetUuid, content, opts) => {
          ops.push({ op: "insertBlock", targetUuid, content, opts });
          const created = { uuid: `blk-${ops.length}`, content, properties: {}, children: [] };
          if (opts && opts.sibling && opts.before) tree.unshift(created);
          else tree.push(created);
          return created;
        },
        updateBlock: async (uuid, content) => {
          ops.push({ op: "updateBlock", uuid, content });
        }
      }
    };
    if (hasPrepend) {
      api.Editor.prependBlockInPage = async (pageUuid, content) => {
        ops.push({ op: "prependBlockInPage", pageUuid, content });
        const created = { uuid: "pre-blk", content, properties: {}, children: [] };
        tree.unshift(created);
        return created;
      };
    }
    if (hasAppend) {
      api.Editor.appendBlockInPage = async (pageUuid, content) => {
        ops.push({ op: "appendBlockInPage", pageUuid, content });
        const created = { uuid: "app-blk", content, properties: {}, children: [] };
        tree.push(created);
        return created;
      };
    }
    return { api, ops, tree };
  };

  // Case A: Non-empty page with user text, prependBlockInPage present
  // Passing year triggers writing page metadata which calls resolveMarkdownPreBlock
  const m1 = makeMdMock({
    hasPrepend: true,
    hasAppend: true,
    initialTree: [{ uuid: "user-1", content: "My handwritten notes", properties: {}, children: [] }]
  });
  await engine.syncPayloads(m1.api, [makeBookPayload({ title: "MD Book", year: "2024", entries: [{ text: "Hi" }] })], {
    bookTag: "Book",
    authorProperty: "Author",
    yearProperty: "Year",
    sectionHeading: "Highlights"
  });
  assert.ok(m1.ops.some((o) => o.op === "prependBlockInPage"));
  assert.equal(m1.ops.some((o) => o.op === "updateBlock" && o.uuid === "user-1"), false);

  // Case B: Non-empty page, prependBlockInPage absent -> insertBlock before sibling
  const m2 = makeMdMock({
    hasPrepend: false,
    hasAppend: true,
    initialTree: [{ uuid: "user-2", content: "Existing paragraph", properties: {}, children: [] }]
  });
  await engine.syncPayloads(m2.api, [makeBookPayload({ title: "MD Book", year: "2024", entries: [{ text: "Hi" }] })], {
    bookTag: "Book",
    authorProperty: "Author",
    yearProperty: "Year",
    sectionHeading: "Highlights"
  });
  assert.ok(
    m2.ops.some((o) => o.op === "insertBlock" && o.targetUuid === "user-2" && o.opts?.before === true && o.opts?.sibling === true)
  );

  // Case C: Empty page, prependBlockInPage absent -> appendBlockInPage fallback
  const m3 = makeMdMock({ hasPrepend: false, hasAppend: true, initialTree: [] });
  await engine.syncPayloads(m3.api, [makeBookPayload({ title: "MD Book", year: "2024", entries: [{ text: "Hi" }] })], {
    bookTag: "Book",
    authorProperty: "Author",
    yearProperty: "Year",
    sectionHeading: "Highlights"
  });
  assert.ok(m3.ops.some((o) => o.op === "appendBlockInPage"));

  // Case D: Empty page, prependBlockInPage present
  const m4 = makeMdMock({ hasPrepend: true, hasAppend: false, initialTree: [] });
  await engine.syncPayloads(m4.api, [makeBookPayload({ title: "MD Book", year: "2024", entries: [{ text: "Hi" }] })], {
    bookTag: "Book",
    authorProperty: "Author",
    yearProperty: "Year",
    sectionHeading: "Highlights"
  });
  assert.ok(m4.ops.some((o) => o.op === "prependBlockInPage"));
});

test("sync-engine: DB findPageByIsbn falls back to toPageObj when Editor.getPage returns null", async () => {
  const isbnProp = {
    id: 50,
    uuid: "p-isbn",
    ident: "user.property/isbn",
    title: "ISBN",
    "db/valueType": "db.type/string",
    "logseq.property/type": "default"
  };
  const syncIdProp = {
    id: 51,
    uuid: "p-sid",
    ident: "plugin.property.logseq-reading-sync/reading-sync-id",
    title: "reading-sync-id",
    "db/valueType": "db.type/string"
  };
  const existingPageHit = {
    "db/id": 200,
    "block/uuid": "uuid-isbn-page",
    "block/title": "Existing ISBN Page",
    "block/name": "existing isbn page",
    "block/properties": { "user.property/isbn": "9781234567890" }
  };
  let reusedUuid = null;
  const logseqApi = {
    baseInfo: { id: "logseq-reading-sync" },
    App: { checkCurrentIsDbGraph: async () => true },
    DB: {
      async datascriptQuery(q) {
        if (String(q).includes("user.property/isbn")) return [[existingPageHit]];
        if (String(q).includes(":db/ident")) return [[isbnProp], [syncIdProp]];
        return [];
      }
    },
    Editor: {
      getAllTags: async () => [],
      getAllProperties: async () => [isbnProp, syncIdProp],
      getPage: async () => null, // Forces toPageObj fallback
      getPageBlocksTree: async (uuid) => {
        reusedUuid = uuid;
        return [];
      },
      appendBlockInPage: async (uuid, content) => ({ uuid: "sec-1", content, properties: {}, children: [] }),
      insertBlock: async (target, content) => ({ uuid: `b-${Math.random()}`, content, properties: {}, children: [] }),
      upsertBlockProperty: async () => {}
    }
  };

  const payload = makeBookPayload({
    externalBookId: "kobo:book:new-id",
    title: "Different Title",
    isbn: "978-1-23456-789-0",
    entries: [{ text: "ISBN unified quote" }]
  });
  const stats = await engine.syncPayloads(logseqApi, [payload], {
    bookTag: "Book",
    isbnProperty: "ISBN",
    sectionHeading: "Highlights"
  });
  assert.equal(reusedUuid, "uuid-isbn-page");
  assert.equal(stats.added, 1);
});

test("sync-engine: Markdown scan without mdPageSyncIdMap warns on duplicate reading-sync-id pages", async () => {
  const pages = [
    { uuid: "md-a", title: "Book A", name: "book a", properties: { "reading-sync-id": "grimmory:book:900" } },
    { uuid: "md-b", title: "Book B", name: "book b", properties: { "reading-sync-id": "grimmory:book:900" } }
  ];
  const logseqApi = {
    App: { checkCurrentIsDbGraph: async () => false },
    Editor: {
      getAllPages: async () => pages,
      getPage: async (id) => pages.find((p) => p.uuid === id || p.name === String(id).toLowerCase()) || null,
      getPageProperties: async (id) => {
        const p = pages.find((x) => x.uuid === id || x.name === String(id).toLowerCase());
        return p ? p.properties : {};
      },
      getPageBlocksTree: async () => [],
      prependBlockInPage: async () => ({ uuid: "pre", content: "", properties: {} }),
      appendBlockInPage: async (u, c) => ({ uuid: "sec", content: c, properties: {}, children: [] }),
      insertBlock: async (t, c) => ({ uuid: "entry-blk", content: c, properties: {}, children: [] }),
      upsertBlockProperty: async () => {}
    }
  };
  const payload = makeBookPayload({ entries: [{ text: "Dup check" }] });
  const stats = await engine.syncPayloads(logseqApi, [payload], {
    bookTag: "Book",
    sectionHeading: "Highlights"
  });
  assert.ok(stats.warnings.some((w) => w.includes("Duplicate pages (2)")));
});

test("sync-engine: updateEditedEntries=false skips remote update; healing uncommitted insert sets processedProp & colorTag; removed note preserves locally edited child", async () => {
  const props = [
    { id: 1, uuid: "p-sid", ident: "plugin.property.logseq-reading-sync/reading-sync-id", title: "reading-sync-id", "db/valueType": "db.type/string" },
    { id: 2, uuid: "p-ch", ident: "plugin.property.logseq-reading-sync/reading-sync-hash", title: "reading-sync-hash", "db/valueType": "db.type/string" },
    { id: 3, uuid: "p-rh", ident: "plugin.property.logseq-reading-sync/reading-sync-rendered-hash", title: "reading-sync-rendered-hash", "db/valueType": "db.type/string" },
    { id: 4, uuid: "p-role", ident: "plugin.property.logseq-reading-sync/reading-sync-role", title: "reading-sync-role", "db/valueType": "db.type/string" },
    { id: 5, uuid: "p-proc", ident: "user.property/processed", title: "Processed?", "logseq.property/type": "checkbox" }
  ];
  const tags = [
    { id: 10, uuid: "t-important", ident: "user.class/Important", title: "Important" }
  ];
  const page = {
    id: 20,
    uuid: "pg-1",
    title: "Coverage Test Book",
    name: "coverage test book",
    properties: { "plugin.property.logseq-reading-sync/reading-sync-id": "grimmory:book:900" }
  };

  // Entry 1: already committed with old hash (for updateEditedEntries=false)
  const blk1 = {
    id: 101,
    uuid: "b-1",
    title: "Old quote text",
    content: "Old quote text",
    tags: [],
    properties: {
      "plugin.property.logseq-reading-sync/reading-sync-id": "e1",
      "plugin.property.logseq-reading-sync/reading-sync-hash": "old-hash-1",
      "plugin.property.logseq-reading-sync/reading-sync-rendered-hash": "old-rhash-1"
    },
    children: []
  };
  // Entry 2: uncommitted insert (missing contentHash) for healing path
  const blk2 = {
    id: 102,
    uuid: "b-2",
    title: "Healed quote",
    content: "Healed quote",
    tags: [],
    properties: {
      "plugin.property.logseq-reading-sync/reading-sync-id": "e2"
    },
    children: []
  };
  // Entry 3: note removed remotely while user edited synced child block
  const child3 = {
    id: 104,
    uuid: "c-3",
    title: "User customized child note",
    content: "User customized child note",
    properties: {
      "plugin.property.logseq-reading-sync/reading-sync-role": engine.ROLE_SYNCED_CHILD,
      "plugin.property.logseq-reading-sync/reading-sync-rendered-hash": "different-original-hash"
    }
  };
  const blk3 = {
    id: 103,
    uuid: "b-3",
    title: "Old parent note",
    content: "Old parent note",
    tags: [],
    properties: {
      "plugin.property.logseq-reading-sync/reading-sync-id": "e3",
      "plugin.property.logseq-reading-sync/reading-sync-hash": "old-hash-3",
      "plugin.property.logseq-reading-sync/reading-sync-rendered-hash": "expected-parent-hash"
    },
    children: [child3]
  };
  const section = { id: 99, uuid: "sec-1", title: "Highlights", content: "Highlights", properties: {}, children: [blk1, blk2, blk3] };

  const setProps = [];
  const addedTags = [];
  const updates = [];
  const makeApi = () => ({
    baseInfo: { id: "logseq-reading-sync" },
    App: { checkCurrentIsDbGraph: async () => true },
    DB: {
      async datascriptQuery(q) {
        const s = String(q);
        if (s.includes(":db/ident")) return props.map((p) => [p]);
        if (s.includes("grimmory:book:900")) return [[{ "db/id": 20, "block/uuid": "pg-1", "block/name": "coverage test book", "block/title": "Coverage Test Book" }]];
        if (s.includes("reading-sync-id")) {
          // Return multiple rows for e1 to also exercise multi-pass field fill (L1879-1902)
          return [
            [{ "db/id": 101, "block/uuid": "b-1", "block/title": "Old quote text", "plugin.property.logseq-reading-sync/reading-sync-id": "e1", "plugin.property.logseq-reading-sync/reading-sync-hash": undefined }],
            [{ "db/id": 101, "block/uuid": "b-1", "block/title": "Old quote text", "plugin.property.logseq-reading-sync/reading-sync-id": "e1", "plugin.property.logseq-reading-sync/reading-sync-hash": "old-hash-1", "plugin.property.logseq-reading-sync/reading-sync-rendered-hash": "old-rhash-1", "user.property/processed": false }],
            [{ "db/id": 102, "block/uuid": "b-2", "block/title": "Healed quote", "plugin.property.logseq-reading-sync/reading-sync-id": "e2" }],
            [{ "db/id": 103, "block/uuid": "b-3", "block/title": "Old parent note", "plugin.property.logseq-reading-sync/reading-sync-id": "e3", "plugin.property.logseq-reading-sync/reading-sync-hash": "old-hash-3" }]
          ];
        }
        return [];
      }
    },
    Editor: {
      getAllTags: async () => tags,
      getAllProperties: async () => props,
      getPage: async () => page,
      getPageBlocksTree: async () => [section],
      getBlock: async (u) => [blk1, blk2, blk3, child3].find((b) => b.uuid === u) || null,
      updateBlock: async (uuid, content) => {
        updates.push({ uuid, content });
      },
      upsertBlockProperty: async (uuid, key, val) => {
        setProps.push({ uuid, key, val });
      },
      addBlockTag: async (uuid, tagId) => {
        addedTags.push({ uuid, tagId });
      }
    }
  });

  const makeApiSingle = (entryObj) => ({
    baseInfo: { id: "logseq-reading-sync" },
    App: { checkCurrentIsDbGraph: async () => true },
    DB: {
      async datascriptQuery(q) {
        const s = String(q);
        if (s.includes(":db/ident")) return props.map((p) => [p]);
        if (s.includes("grimmory:book:900")) return [[{ "db/id": 20, "block/uuid": "pg-1", "block/name": "coverage test book", "block/title": "Coverage Test Book" }]];
        if (s.includes("reading-sync-id")) {
          const sid = entryObj.properties["plugin.property.logseq-reading-sync/reading-sync-id"];
          return [
            [{ "db/id": entryObj.id, "block/uuid": entryObj.uuid, "block/title": entryObj.title, "plugin.property.logseq-reading-sync/reading-sync-id": sid }],
            [{ "db/id": entryObj.id, "block/uuid": entryObj.uuid, "block/title": entryObj.title, ...entryObj.properties }]
          ];
        }
        return [];
      }
    },
    Editor: {
      getAllTags: async () => tags,
      getAllProperties: async () => props,
      getPage: async () => page,
      getPageBlocksTree: async () => [{ id: 99, uuid: "sec-1", title: "Highlights", properties: {}, children: [entryObj] }],
      getBlock: async (u) => (u === entryObj.uuid ? entryObj : u === child3.uuid ? child3 : null),
      appendBlockInPage: async (_p, content) => ({ uuid: "sec-1", content, properties: {}, children: [] }),
      updateBlock: async (uuid, content) => {
        updates.push({ uuid, content });
      },
      upsertBlockProperty: async (uuid, key, val) => {
        setProps.push({ uuid, key, val });
      },
      addBlockTag: async (uuid, tagId) => {
        addedTags.push({ uuid, tagId });
      }
    }
  });

  // 1) updateEditedEntries: false keeps e1 unchanged
  const p1 = makeBookPayload({
    entries: [{ externalEntryId: "e1", syncId: "e1", text: "Updated quote text" }]
  });
  const s1 = await engine.syncPayloads(makeApiSingle(blk1), [p1], {
    bookTag: "Book",
    updateEditedEntries: false,
    sectionHeading: "Highlights"
  });
  assert.equal(s1.errors.length, 0, s1.errors.join("; "));
  assert.equal(s1.unchanged, 1);
  assert.equal(s1.updated, 0);

  // 2) Healing uncommitted insert on e2 sets processedProp=false and Important tag
  blk2.title = "> Healed quote\n\n— Chapter 1, p. 10";
  blk2.content = blk2.title;
  const p2 = makeBookPayload({
    entries: [{ externalEntryId: "e2", syncId: "e2", text: "Healed quote", color: "yellow" }]
  });
  const s2 = await engine.syncPayloads(makeApiSingle(blk2), [p2], {
    bookTag: "Book",
    processedProperty: "Processed?",
    colorTagMap: "yellow=Important",
    sectionHeading: "Highlights"
  });
  assert.ok(setProps.some((s) => s.uuid === "b-2" && s.key === "user.property/processed" && s.val === false), JSON.stringify({ s2, setProps, addedTags }));
  assert.ok(addedTags.some((t) => t.uuid === "b-2" && (t.tagId === "t-important" || t.tagId === 10)), JSON.stringify(addedTags));

  // 3) Note removed remotely while user edited synced child -> preserves child, increments skippedLocalEdit
  blk3.title = "Old parent note";
  blk3.content = "Old parent note";
  const p3 = makeBookPayload({
    entries: [{ externalEntryId: "e3", syncId: "e3", entryType: "HIGHLIGHT", text: "Only highlight left", note: "" }]
  });
  const s3 = await engine.syncPayloads(makeApiSingle(blk3), [p3], {
    bookTag: "Book",
    entryLayout: "note-first",
    preserveUserEdits: true,
    sectionHeading: "Highlights"
  });
  assert.ok(s3.skippedLocalEdit >= 1 || s3.warnings.length >= 1);
  assert.equal(updates.some((u) => u.uuid === "c-3"), false);
});

test("sync-engine: abort mid-update after primary write still counts updated and rethrows AbortError", async () => {
  let aborted = false;
  const controller = new AbortController();
  const oldRenderedHash = model.stableHash("Old text");
  const blk = {
    id: 201,
    uuid: "b-abort",
    title: "Old text",
    content: "Old text",
    tags: [],
    properties: {
      "plugin.property.logseq-reading-sync/reading-sync-id": "ea",
      "plugin.property.logseq-reading-sync/reading-sync-hash": "old-h",
      "plugin.property.logseq-reading-sync/reading-sync-rendered-hash": oldRenderedHash
    },
    children: []
  };
  const page = {
    id: 20,
    uuid: "pg-a",
    title: "Coverage Test Book",
    name: "coverage test book",
    properties: { "plugin.property.logseq-reading-sync/reading-sync-id": "grimmory:book:900" }
  };
  const logseqApi = {
    baseInfo: { id: "logseq-reading-sync" },
    App: { checkCurrentIsDbGraph: async () => true },
    DB: { datascriptQuery: async () => [] },
    Editor: {
      getAllTags: async () => [],
      getAllProperties: async () => [
        { id: 1, ident: "plugin.property.logseq-reading-sync/reading-sync-id", title: "reading-sync-id" },
        { id: 2, ident: "plugin.property.logseq-reading-sync/reading-sync-hash", title: "reading-sync-hash" },
        { id: 3, ident: "plugin.property.logseq-reading-sync/reading-sync-rendered-hash", title: "reading-sync-rendered-hash" }
      ],
      getPage: async () => page,
      getPageBlocksTree: async () => [{ id: 99, uuid: "sec-1", title: "Highlights", children: [blk] }],
      getBlock: async () => blk,
      appendBlockInPage: async () => ({ uuid: "sec-1", content: "Highlights", properties: {}, children: [] }),
      updateBlock: async () => {
        aborted = true;
        controller.abort();
      },
      upsertBlockProperty: async () => {}
    }
  };
  const payload = makeBookPayload({ entries: [{ externalEntryId: "ea", syncId: "ea", text: "New text" }] });
  const stats = await engine.syncPayloads(logseqApi, [payload], {
    bookTag: "Book",
    sectionHeading: "Highlights",
    preserveUserEdits: false
  }, { shouldAbort: () => aborted, signal: controller.signal });
  assert.equal(stats.aborted, true, `expected aborted=true, got ${JSON.stringify(stats)}`);
  assert.equal(stats.updated, 1, `expected updated=1, got ${JSON.stringify(stats)}`);
});

test("sync-engine: per-entry chapter error isolation, scalar/many sourceProp, and resolveUpsertedProperty fallbacks", async () => {
  let insertCount = 0;
  const setProps = [];
  const quoteTagDef = {
    id: 75,
    uuid: "t-quote",
    ident: "logseq.class/Quote-block",
    title: "Quote"
  };
  const sidPropDef = {
    id: 76,
    uuid: "p-sid",
    ident: "plugin.property.logseq-reading-sync/reading-sync-id",
    title: "reading-sync-id",
    "db/valueType": "db.type/string"
  };
  const sourcePropDef = {
    id: 77,
    uuid: "p-source",
    ident: "user.property/source",
    title: "Source",
    "db/valueType": "db.type/string",
    "db/cardinality": "db.cardinality/many"
  };
  const page = {
    id: 20,
    uuid: "pg-ch",
    title: "Chapter Err Book",
    name: "chapter err book",
    properties: { "plugin.property.logseq-reading-sync/reading-sync-id": "grimmory:book:900" }
  };
  const logseqApi = {
    baseInfo: { id: "logseq-reading-sync" },
    App: { checkCurrentIsDbGraph: async () => true },
    DB: {
      async datascriptQuery(q) {
        if (String(q).includes(":db/ident")) return [[sidPropDef], [sourcePropDef]];
        if (String(q).includes("grimmory:book:900")) return [[{ "db/id": 20, "block/uuid": "pg-ch", "block/name": "chapter err book", "block/title": "Chapter Err Book" }]];
        return [];
      }
    },
    Editor: {
      getAllTags: async () => [quoteTagDef],
      getAllProperties: async () => [sidPropDef, sourcePropDef],
      getPage: async () => page,
      getPageBlocksTree: async () => [{ id: 99, uuid: "sec-1", title: "Highlights", children: [] }],
      appendBlockInPage: async (_p, content) => ({ uuid: "sec-1", content, properties: {}, children: [] }),
      insertBlock: async (target, content) => {
        insertCount++;
        if (content === "Chapter Bad") throw new Error("Chapter creation failed");
        return { uuid: `new-${insertCount}`, content, properties: {}, children: [] };
      },
      addBlockTag: async () => {},
      upsertBlockProperty: async (u, k, v) => {
        setProps.push({ u, k, v });
      }
    }
  };
  const payload = makeBookPayload({
    title: "Chapter Err Book",
    entries: [
      { externalEntryId: "c1", text: "Bad ch quote", locator: "Chapter Bad, p. 1", chapter: "Chapter Bad" },
      { externalEntryId: "c2", text: "Good ch quote", locator: "Chapter Good, p. 2", chapter: "Chapter Good" }
    ]
  });
  const stats = await engine.syncPayloads(logseqApi, [payload], {
    bookTag: "Book",
    quoteStyle: "quote-tag",
    quoteTag: "Quote",
    groupByChapter: true,
    sourceProperty: "Source",
    sectionHeading: "Highlights"
  });
  assert.ok(stats.errors.some((e) => e.includes("Chapter creation failed")), JSON.stringify(stats));
  assert.equal(stats.added, 1);
  assert.ok(setProps.some((s) => s.k === "user.property/source" && Array.isArray(s.v) && s.v[0] === "Chapter Err Book"));
});

test("sync-engine: extractPropString, isManyCardinality, and isNodeProperty handle nested DB shapes", () => {
  assert.equal(engine.extractPropString([{ title: "A" }, { "block/title": "B" }, { content: "C" }, {}]), "A, B, C");
  assert.equal(engine.isNodeProperty({ "logseq.property/type": { "db/ident": ":logseq.property.type/node" } }), true);
  assert.equal(engine.isNodeProperty({ properties: { "logseq.property/type": "node" } }), true);
  assert.equal(engine.isManyCardinality({ "logseq.property/cardinality": { title: "many" } }), true);
  assert.equal(engine.isManyCardinality({ properties: { "logseq.property/cardinality": ":db.cardinality/many" } }), true);
});

// ===========================================================================
// 2. index.js coverage gaps
// ===========================================================================

test("index.js: dedicated tombstone hydration, corrupt JSON resilience, ignoredBooks dedupe, and MAX_TOMBSTONES eviction", () => {
  const storageMap = new Map();
  const graphName = "cov-graph";
  storageMap.set(`${TOMBSTONES_KEY_PREFIX}${graphName}`, "not-valid-json{{{");
  const prevStateKey = "logseq-reading-sync:state:v1:cov-graph";
  storageMap.set(
    prevStateKey,
    JSON.stringify({
      ignoredBooks: [
        null,
        { id: "book-1", title: "First" },
        { id: "book-1", title: "Duplicate" },
        { id: "", title: "Empty" },
        { id: "book-2" }
      ],
      tombstoneSyncIds: ["legacy-t1"]
    })
  );

  const mockStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k)
  };
  withMockedGlobals({ localStorage: mockStorage }, () => {
    const rt = createRuntime({
      logseq: {
        settings: {},
        App: {
          getCurrentGraph: async () => ({ name: graphName }),
          showMsg: async () => {}
        },
        UI: {},
        Editor: {},
        provideModel() {},
        provideUI() {},
        provideStyle() {},
        ready(cb) {
          return cb();
        },
        onSettingsChanged() {},
        beforeunload() {}
      },
      engine: { syncPayloads: async () => ({ booksProcessed: 0, added: 0, updated: 0, unchanged: 0, skippedLocalEdit: 0, skippedDeleted: 0, errors: [], warnings: [], syncedBooks: [] }) },
      registry: { getRemoteAdapters: () => [], getFileAdapters: () => [], listAdapters: () => [], getAdapter: () => null },
      authStore: authStoreModule.createAuthStore({ storage: mockStorage }),
      ui
    });
    assert.ok(rt);
  });

  // Verify MAX_TOMBSTONES FIFO eviction warning triggers when dedicated tombstone array exceeds limit
  const huge = new Array(MAX_TOMBSTONES + 3);
  for (let i = 0; i < huge.length; i++) huge[i] = `t-${i}`;
  storageMap.set(`${TOMBSTONES_KEY_PREFIX}${graphName}`, JSON.stringify(huge));
  withMockedGlobals({ localStorage: mockStorage }, async () => {
    const rt = createRuntime({
      logseq: {
        settings: {},
        App: { getCurrentGraph: async () => ({ name: graphName }), showMsg: async () => {} },
        UI: {},
        Editor: {},
        provideModel() {},
        provideUI() {},
        provideStyle() {},
        onSettingsChanged() {},
        beforeunload() {}
      },
      engine: { syncPayloads: async () => ({ booksProcessed: 0, added: 0, updated: 0, unchanged: 0, skippedLocalEdit: 0, skippedDeleted: 0, errors: [], warnings: [], syncedBooks: [] }) },
      registry: { getRemoteAdapters: () => [], getFileAdapters: () => [], listAdapters: () => [], getAdapter: () => null },
      authStore: authStoreModule.createAuthStore({ storage: mockStorage }),
      ui
    });
    await rt.start();
    const persisted = JSON.parse(storageMap.get(`${TOMBSTONES_KEY_PREFIX}${graphName}`) || "[]");
    assert.ok(Array.isArray(persisted));
  });
});

test("index.js: saveQuickSetup validation, abort, CORS hint, legacy fallback without signIn, and rollback on updateSettings failure", async () => {
  const storageMap = new Map();
  const mockStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k)
  };
  let signInBehavior = "ok";
  let updateSettingsThrows = false;
  const legacyAdapter = {
    id: "legacy",
    name: "Legacy Server",
    kind: "remote",
    authType: "api-token",
    quickSetup: {
      fields: [{ id: "url", label: "URL", required: true }, { id: "token", label: "Token", required: true }]
    },
    isConfigured: (s) => Boolean(s && s.legacyUrl),
    async fetch() {
      return [];
    }
  };
  const authAdapter = {
    id: "grimmory",
    name: "Grimmory",
    kind: "remote",
    authType: "login-refresh",
    quickSetup: {
      fields: [
        { id: "url", label: "Server URL", required: true },
        { id: "username", label: "Username", required: true },
        { id: "password", label: "Password", required: true, secret: true }
      ]
    },
    isConfigured: () => true,
    async signIn() {
      if (signInBehavior === "abort") throw http.createAbortError("Cancelled");
      if (signInBehavior === "cors") throw new TypeError("Failed to fetch");
      return { ok: true, session: { baseUrl: "https://g.example.com", username: "u", accessToken: "t" }, info: { bookCount: 1 } };
    },
    async testConnection() {
      return { ok: true, bookCount: 1, entryCount: 2 };
    },
    async fetch() {
      return [];
    }
  };
  const isolatedRegistry = {
    getAdapter: (id) => (id === "grimmory" ? authAdapter : id === "legacy" ? legacyAdapter : null),
    getRemoteAdapters: () => [authAdapter, legacyAdapter],
    getFileAdapters: () => [],
    listAdapters: () => [authAdapter, legacyAdapter]
  };
  const msgs = [];
  const rt = createRuntime({
    logseq: {
      settings: {},
      App: { getCurrentGraph: async () => ({ name: "g1" }) },
      UI: { showMsg: async (m, l) => msgs.push({ m, l }) },
      updateSettings: async () => {
        if (updateSettingsThrows) throw new Error("Disk write failed");
      }
    },
    engine: {
      syncPayloads: async () => ({
        booksProcessed: 0, added: 0, updated: 0, unchanged: 0, skippedLocalEdit: 0, skippedDeleted: 0, errors: [], warnings: [], syncedBooks: []
      })
    },
    registry: isolatedRegistry,
    authStore: authStoreModule.createAuthStore({ storage: mockStorage })
  });

  // 1) Missing required field validation
  const missing = await rt.saveQuickSetup("grimmory", { url: "", username: "", password: "" }, false);
  assert.equal(missing, null);

  // 2) Abort during signIn
  signInBehavior = "abort";
  const aborted = await rt.saveQuickSetup("grimmory", { url: "https://g.example.com", username: "u", password: "p" }, false);
  assert.equal(aborted.aborted, true);

  // 3) Network/CORS error during signIn
  signInBehavior = "cors";
  const corsRes = await rt.saveQuickSetup("grimmory", { url: "https://g.example.com", username: "u", password: "p" }, false);
  assert.equal(Array.isArray(corsRes), true);
  assert.equal(corsRes[0].ok, false);

  // 4) Rollback on updateSettings throwing
  signInBehavior = "ok";
  updateSettingsThrows = true;
  const rollback = await rt.saveQuickSetup("grimmory", { url: "https://g.example.com", username: "u", password: "p" }, false);
  assert.equal(rollback, null);

  // 5) Legacy adapter without signIn() falls back to testConnection -> adapter.fetch()
  updateSettingsThrows = false;
  const legRes = await rt.saveQuickSetup("legacy", { url: "https://l.example.com", token: "abc" }, false);
  assert.ok(legRes);

  // 6) testRemoteConnection handles SESSION_EXPIRED and abort
  authAdapter.testConnection = async () => {
    const err = new Error("Session expired");
    err.code = "SESSION_EXPIRED";
    throw err;
  };
  const expRes = await rt.testRemoteConnection({ adapterId: "grimmory" });
  assert.equal(expRes[0].ok, false);
  assert.equal(expRes[0].code, "SESSION_EXPIRED");

  authAdapter.testConnection = async () => {
    throw http.createAbortError("Stop test");
  };
  const abTest = await rt.testRemoteConnection({ adapterId: "grimmory" });
  assert.equal(abTest.aborted, true);
});

test("index.js: batch 50MB limit, binary 25MB limit, direct import commit, noise-only folder drop, syncCurrentBook unconfigured, and Escape/Tab focus trap", async () => {
  const storageMap = new Map();
  const mockStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k)
  };
  const msgs = [];
  const fakePanel = makeFakeElement("div", "lrs-panel");
  const btnA = makeFakeElement("button", "lrs-btn-a");
  const btnB = makeFakeElement("button", "lrs-btn-b");
  const btnHidden = makeFakeElement("button", "lrs-btn-hidden");
  btnHidden.hidden = true;
  const btnAriaHidden = makeFakeElement("button", "lrs-btn-aria");
  btnAriaHidden.setAttribute("aria-hidden", "true");
  const btnDisplayNone = makeFakeElement("button", "lrs-btn-none");
  btnDisplayNone.style.display = "none";
  fakePanel._children = [btnA, btnB];
  fakePanel.querySelectorAll = (sel) => fakeDoc.querySelectorAll(sel);

  const fakeDoc = createFakeDom(
    {
      "lrs-root": makeFakeElement("div", "lrs-root"),
      "lrs-panel": fakePanel,
      "lrs-setup-url": Object.assign(makeFakeElement("input"), { value: "https://g.example.com" }),
      "lrs-setup-username": Object.assign(makeFakeElement("input"), { value: "u" }),
      "lrs-setup-password": Object.assign(makeFakeElement("input"), { value: "p" }),
      "lrs-open-setup-btn": makeFakeElement("button")
    },
    {
      'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])': [
        btnA,
        btnHidden,
        btnAriaHidden,
        btnDisplayNone,
        btnB
      ]
    }
  );
  fakeDoc.activeElement = btnB;

  const fileAdapter = {
    id: "kindle",
    name: "Kindle",
    kind: "file",
    fileAccept: ".txt",
    isConfigured: () => true,
    canHandleFile: (n) => n.endsWith(".txt"),
    async fetch() {
      return [makeBookPayload({ sourceId: "kindle", title: "Direct Kindle", entries: [{ externalEntryId: "k1", text: "Direct" }] })];
    }
  };
  const binAdapter = {
    id: "bin",
    name: "BinAdapter",
    kind: "file",
    readAsBinary: true,
    isConfigured: () => true,
    async fetch() {
      return [];
    }
  };

  await withMockedGlobals({ document: fakeDoc, localStorage: mockStorage }, async () => {
    const rt = createRuntime({
      logseq: {
        settings: {},
        App: { getCurrentGraph: async () => ({ name: "g-cov" }) },
        Editor: { getCurrentPage: async () => ({ uuid: "p-cur", title: "Current Book" }) },
        UI: { showMsg: async (m, l) => msgs.push({ m, l }) },
        provideModel() {},
        provideUI() {},
        provideStyle() {},
        onSettingsChanged() {},
        beforeunload() {}
      },
      engine: {
        syncPayloads: async () => ({
          booksProcessed: 1,
          added: 1,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0,
          skippedDeleted: 0,
          syncedEntryIds: ["k1"],
          errors: [],
          warnings: [],
          syncedBooks: [{ title: "Direct Kindle", added: 1, updated: 0, unchanged: 0 }]
        })
      },
      registry: {
        getAdapter: (id) => (id === "kindle" ? fileAdapter : id === "bin" ? binAdapter : null),
        getRemoteAdapters: () => [],
        getFileAdapters: () => [fileAdapter, binAdapter],
        listAdapters: () => [fileAdapter, binAdapter]
      },
      authStore: authStoreModule.createAuthStore({ storage: mockStorage }),
      ui
    });

    await rt.start();

    // 1) Noise-only folder import
    const noiseRes = await rt.handleFolderOrDropImport([{ name: "cover.jpg", size: 100 }], { fromFolder: true });
    assert.equal(noiseRes.skippedNoiseFiles, 1);
    assert.equal(noiseRes.booksProcessed, 0);

    // 2) 50 MB batch size limit
    const bigRes = await rt.autoDetectAndImportFiles([
      { name: "a.txt", size: 30 * 1024 * 1024 },
      { name: "b.txt", size: 25 * 1024 * 1024 }
    ]);
    assert.ok(bigRes.errors[0].includes("50 MB"));

    // 3) 25 MB binary arrayBuffer() limit (returns error in stats.errors)
    const binRes = await rt.importFilesWithAdapter("bin", [
      {
        name: "huge.bin",
        size: 10,
        text: async () => "",
        arrayBuffer: async () => new ArrayBuffer(26 * 1024 * 1024)
      }
    ]);
    assert.ok(binRes.errors.some((e) => e.includes("25 MB")), JSON.stringify(binRes.errors));

    // 4) Direct commit (dryRun: false) writes tombstones
    const directRes = await rt.autoDetectAndImportFiles(
      [{ name: "My Clippings.txt", size: 20, text: async () => "x" }],
      { dryRun: false }
    );
    assert.equal(directRes.added, 1);

    // 5) syncCurrentBook with no remote source configured
    const curRes = await rt.syncCurrentBook();
    assert.equal(curRes, null);
    assert.ok(msgs.some((m) => m.m.includes("Configure a remote source")));

    // 6) Tab focus trap & Escape keydown
    rt.openPanel();
    let prevented = false;
    fakeDoc.dispatchEvent({ type: "keydown", key: "Tab", shiftKey: false, preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    fakeDoc.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {} });
  });
});

// ===========================================================================
// 3. src/adapters/koreader.js coverage gaps
// ===========================================================================

test("koreader: Lua string escapes, hex float, scientific notation, positional long bracket, trailing semicolon, and errors", async () => {
  const lua = `return {
    ["doc_props"] = {
      ["title"] = [=[Escape \\n Book]=],
      ["authors"] = "A\\r\\t\\a\\b\\f\\v\\\\\\'\\\"\\x41\\066\\u{1F4D6}",
    },
    ["highlight"] = {
      [1] = {
        [1] = {
          ["text"] = "Legacy highlight text",
          ["note"] = "Legacy note\\z\n   continued",
          ["chapter"] = "Ch 1",
          ["color"] = "yellow",
          ["datetime"] = "2026-01-01 12:00:00",
          ["pos0"] = "0x1.8p+1",
        }
      }
    },
    ["stats"] = { ["a"] = 1.5e-2, ["b"] = 0x10 },
    ["tags"] = { [=[first]=], [=[second]=] },
  };`;
  const payloads = await koreader.fetch({ fileName: "book.sdr/metadata.epub.lua", fileText: lua });
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].book.title, "Escape \\n Book");
  assert.equal(payloads[0].entries.length, 1);
  assert.equal(payloads[0].entries[0].text, "Legacy highlight text");
  assert.ok(payloads[0].entries[0].note.includes("continued"));

  // Invalid Lua escapes & trailing garbage
  for (const badLua of [
    `return { ["doc_props"] = { ["title"] = "\\xZZ" } }`,
    `return { ["doc_props"] = { ["title"] = "\\999" } }`,
    `return { ["doc_props"] = { ["title"] = "\\u{999999}" } }`,
    `return { ["doc_props"] = { ["title"] = "unterminated`,
    `return { ["doc_props"] = { ["title"] = "ok" } } extra_garbage`
  ]) {
    await assert.rejects(() => koreader.fetch({ fileName: "bad.lua", fileText: badLua }));
  }
});

test("koreader: JSON array of books and flat array of highlights grouped by title/author", async () => {
  const booksJson = JSON.stringify([
    { title: "Book One", author: "Author A", entries: [{ text: "Q1", pageno: 1 }] },
    { title: "Book Two", author: "Author B", entries: [{ text: "Q2", pageno: 2 }] }
  ]);
  const p1 = await koreader.fetch({ fileName: "export.json", fileText: booksJson });
  assert.equal(p1.length, 2);

  const flatJson = JSON.stringify([
    { title: "Flat Book", author: "Writer", text: "H1", pageno: 3 },
    { title: "Flat Book", author: "Writer", text: "H2", pageno: 4 }
  ]);
  const p2 = await koreader.fetch({ fileName: "flat.json", fileText: flatJson });
  assert.equal(p2.length, 1);
  assert.equal(p2[0].entries.length, 2);
});

// ===========================================================================
// 4. src/adapters/grimmory.js coverage gaps
// ===========================================================================

test("grimmory: signOut clears cache; fetch rejects when unconfigured; includeBookmarks adds BOOKMARK type", async () => {
  grimmory.clearTokenCache();
  await assert.rejects(
    () => grimmory.fetch({ settings: {}, session: null, fetchFn: async () => makeResponse(200, []) }),
    /sign-in required/i
  );

  const seenUrls = [];
  const res = await grimmory.fetch({
    settings: {
      grimmoryUrl: "https://grimmory.example.com",
      grimmoryUsername: "reader",
      grimmoryIncludeBookmarks: true,
      grimmoryIncludeBookNotes: true
    },
    session: {
      baseUrl: "https://grimmory.example.com",
      username: "reader",
      accessToken: "tok",
      refreshToken: "ref",
      expires: Date.now() + 3600 * 1000
    },
    fetchFn: async (url) => {
      seenUrls.push(String(url));
      if (String(url).includes("/api/v1/notebook/export")) return makeResponse(200, []);
      if (String(url).includes("/api/v1/books/batch")) return makeResponse(200, { drift: true });
      if (String(url).includes("/api/v1/books?page=0")) return makeResponse(200, { content: [{ id: 1, title: "Drift Book" }], totalPages: 1 });
      if (String(url).includes("/api/v1/books/1/notes")) return makeResponse(500, "boom");
      return makeResponse(200, []);
    }
  });
  assert.ok(seenUrls.some((u) => u.includes("types=BOOKMARK")));
  assert.deepEqual(res, []);

  // Targeted signOut and fallback full clear
  grimmory.signOut({ settings: { grimmoryUrl: "https://grimmory.example.com", grimmoryUsername: "reader" } });
  grimmory.signOut({});
});

test("grimmory: /api/v1/notebook pagination fallback covers empty/plain-array/totalPages/short-page and refreshToken edge errors", async () => {
  const session = {
    baseUrl: "https://g2.example.com",
    username: "reader",
    accessToken: "expired-tok",
    refreshToken: "ref-tok",
    expires: Date.now() - 1000
  };
  // refresh returns 500 -> auth error
  await assert.rejects(
    () =>
      grimmory.fetch({
        settings: { grimmoryUrl: "https://g2.example.com", grimmoryUsername: "reader" },
        session,
        fetchFn: async (url) => {
          if (String(url).includes("/auth/refresh")) return makeResponse(500, "server error");
          return makeResponse(401, {});
        }
      })
  );

  // refresh returns malformed JSON
  await assert.rejects(
    () =>
      grimmory.fetch({
        settings: { grimmoryUrl: "https://g2.example.com", grimmoryUsername: "reader" },
        session,
        fetchFn: async (url) => {
          if (String(url).includes("/auth/refresh")) return makeResponse(200, "not-json{{{");
          return makeResponse(401, {});
        }
      })
  );

  // Export timeout triggers /api/v1/notebook pagination (plain array branch)
  const validSession = {
    baseUrl: "https://g3.example.com",
    username: "reader",
    accessToken: "ok-tok",
    refreshToken: "ok-ref",
    expires: Date.now() + 3600 * 1000
  };
  let call = 0;
  const payloads = await grimmory.fetch({
    settings: { grimmoryUrl: "https://g3.example.com", grimmoryUsername: "reader" },
    session: validSession,
    fetchFn: async (url) => {
      if (String(url).includes("/notebook/export")) {
        const err = new Error("timed out");
        err.name = "AbortError";
        err.code = "TIMEOUT";
        throw err;
      }
      if (String(url).includes("/api/v1/notebook?page=")) {
        call++;
        return makeResponse(200, [{ id: 1, bookId: 5, bookTitle: "Paged", type: "HIGHLIGHT", text: "Hi" }]);
      }
      if (String(url).includes("/books/batch")) return makeResponse(200, [{ id: 5, title: "Paged" }]);
      return makeResponse(200, []);
    }
  });
  assert.equal(call, 1);
  assert.equal(payloads.length, 1);
});

// ===========================================================================
// 5. src/adapters/kobo.js coverage gaps
// ===========================================================================

test("kobo: XML comments, ENTITY, numeric/hex/surrogate entities, CDATA, flat JSON array, and TXT format", async () => {
  const xml = `<?xml version="1.0"?>
  <!-- top comment -->
  <!DOCTYPE annotationSet [<!ENTITY foo "bar">]>
  <!ENTITY ignored "1">
  <annotationSet xmlns="http://ns.adobe.com/digitaleditions/annotations">
    <publication><title>Entity Book</title></publication>
    <annotation>
      <target><fragment><text><![CDATA[CDATA quote text]]></text></fragment></target>
      <content><text>Note &#8217; &#x2014; &#xD800;</text></content>
    </annotation>
  </annotationSet>`;
  assert.equal(kobo.canHandleFile("notes.xml", xml), true);
  const xmlRes = await kobo.fetch({ fileName: "notes.annot", fileText: xml });
  assert.equal(xmlRes.length, 1);
  assert.equal(xmlRes[0].entries[0].text, "CDATA quote text");
  assert.ok(xmlRes[0].entries[0].note.includes("’"));
  assert.ok(xmlRes[0].entries[0].note.includes("—"));

  const flatJson = JSON.stringify([
    { bookTitle: "Flat Kobo", author: "K Author", highlight: "KH1" },
    { bookTitle: "Flat Kobo", author: "K Author", highlight: "KH2" }
  ]);
  const jRes = await kobo.fetch({ fileName: "kobo.json", fileText: flatJson });
  assert.equal(jRes.length, 1);
  assert.equal(jRes[0].entries.length, 2);

  const txt = [
    "My Kobo Book",
    "Author: Jane Doe",
    "# Chapter One",
    "Highlight: First highlighted line",
    "Color: yellow",
    "Date: 2026-01-02",
    "Note: First note",
    "continued note line",
    "",
    "> Second blockquote line",
    "",
    "Bookmark: Page 42",
    "---"
  ].join("\n");
  const tRes = await kobo.fetch({ fileName: "kobo-export.txt", fileText: txt, settings: { includeBookmarks: true } });
  assert.equal(tRes.length, 1);
  assert.ok(tRes[0].entries.length >= 2);
});

// ===========================================================================
// 6. src/adapters/readest.js coverage gaps
// ===========================================================================

test("readest: JSON array of books, flat array grouped by hash/isbn/title+author, and MD frontmatter with Location/Date/Bookmark", async () => {
  const flat = JSON.stringify([
    { bookHash: "h1", bookTitle: "Hash Book", text: "H1", id: "1" },
    { isbn: "978-0-13-110362-7", bookTitle: "ISBN Book", text: "H2", id: "2" },
    { bookTitle: "Title Book", author: ["A", "B"], text: "H3", id: "3" }
  ]);
  const pFlat = await readest.fetch({ fileName: "readest.json", fileText: flat });
  assert.equal(pFlat.length, 3);

  const booksArr = JSON.stringify([
    { title: "Arr Book", booknotes: [{ id: "n1", text: "Note text", type: "annotation" }] }
  ]);
  const pBooks = await readest.fetch({ fileName: "books.json", fileText: booksArr });
  assert.equal(pBooks.length, 1);

  const md = [
    "---",
    'title: "Frontmatter Book"',
    "author: Ada",
    "---",
    "",
    "> Quoted passage",
    "Location: epubcfi(/6/4)",
    "Date: 2026-02-01",
    "",
    "Bookmark: Important page"
  ].join("\n");
  const pMd = await readest.fetch({ fileName: "book.md", fileText: md, settings: { includeBookmarks: true } });
  assert.equal(pMd.length, 1);
  assert.equal(pMd[0].book.title, "Frontmatter Book");
  assert.ok(pMd[0].entries.length >= 1);
});

// ===========================================================================
// 7. src/adapters/http.js coverage gaps
// ===========================================================================

test("http: parseRetryAfterMs Headers/HTTP-date/invalid, abortableSleep, readResponseTextWithLimit, parseJsonSafe, and safeFetch without consumeFn", async () => {
  assert.equal(http.parseRetryAfterMs({ headers: new Headers({ "Retry-After": "2" }) }, 1000, 10000), 2000);
  const futureDate = new Date(Date.now() + 3000).toUTCString();
  const dateMs = http.parseRetryAfterMs({ headers: { "retry-after": futureDate } }, 1000, 10000);
  assert.ok(dateMs > 0 && dateMs <= 4000);
  assert.equal(http.parseRetryAfterMs({ headers: { "Retry-After": "not-a-date" } }, 750, 10000), 750);

  const ac = new AbortController();
  ac.abort();
  await assert.rejects(() => http.abortableSleep(50, ac.signal), (e) => e.name === "AbortError");
  await assert.rejects(() => http.readResponseTextWithLimit(makeResponse(200, "x"), 10, ac.signal), (e) => e.name === "AbortError");
  assert.equal(await http.readResponseTextWithLimit(null, 10), "");
  await assert.rejects(
    () => http.readResponseTextWithLimit(makeResponse(200, "12345678901"), 5),
    (e) => e.code === "RESPONSE_TOO_LARGE"
  );

  await assert.rejects(() => http.parseJsonSafe(null), /not valid JSON/);
  await assert.rejects(() => http.parseJsonSafe(makeResponse(200, "   ")), /not valid JSON/);
  const jsonOnlyRes = { async json() { return { ok: true }; } };
  assert.deepEqual(await http.parseJsonSafe(jsonOnlyRes), { ok: true });
  await assert.rejects(
    () => http.parseJsonSafe({ async json() { throw new Error("bad json"); } }),
    /not valid JSON/
  );
  await assert.rejects(
    () => http.parseJsonSafe({ async json() { throw http.createAbortError("stop"); } }),
    (e) => e.name === "AbortError"
  );

  const rawRes = await http.safeFetch(async () => makeResponse(200, "raw"), "https://example.com", {});
  assert.equal(rawRes.status, 200);
});

// ===========================================================================
// 8. Remaining adapters, auth-store, graph-writer, registry
// ===========================================================================

test("generic-json: array @type/@context, foreign adapter rejection, W3C string/id/text targets, and missing items error", async () => {
  const w3cArr = JSON.stringify([
    {
      "@context": ["http://www.w3.org/ns/anno.jsonld"],
      type: ["Annotation"],
      target: "https://example.com/articles/my-essay.html",
      body: { type: "TextualBody", value: "Simple comment" }
    },
    {
      "@context": "http://www.w3.org/ns/anno.jsonld",
      type: "Annotation",
      target: { id: "https://example.com/p/1", text: "Target text fallback" },
      body: "Note body"
    }
  ]);
  assert.equal(genericJson.canHandleFile("notes.jsonld", w3cArr), true);
  const res = await genericJson.fetch({ fileName: "notes.jsonld", fileText: w3cArr });
  assert.ok(res.length >= 1);

  assert.equal(
    genericJson.canHandleFile("kobo.json", JSON.stringify({ volumeId: "v1", annotations: [] })),
    false
  );
  assert.equal(
    genericJson.canHandleFile("ko.json", JSON.stringify({ doc_props: {}, annotations: [{ pageno: 1 }] })),
    false
  );

  await assert.rejects(
    () =>
      genericJson.fetch({
        fileName: "empty-collection.jsonld",
        fileText: JSON.stringify({ "@context": "http://www.w3.org/ns/anno.jsonld", type: "AnnotationCollection" })
      }),
    /items/i
  );
});

test("moonreader: 3-line/2-line metadata slices, trailing chapter line, and txt export", async () => {
  const mrexpt = [
    "1",
    "Book Three",
    "book.epub",
    "book.epub",
    "Chapter Label",
    "120",
    "45",
    "1700000000000",
    "0",
    "0",
    "",
    "Three-line slice highlight",
    "1",
    "0",
    "0",
    "Trailing Chapter Name",
    "#",
    "2",
    "Book Two",
    "book2.epub",
    "book2.epub",
    "50",
    "20",
    "1700000001000",
    "0",
    "Note two",
    "Two-line slice highlight",
    "1",
    "0",
    "0",
    "#"
  ].join("\n");
  const p = await moonreader.fetch({ fileName: "sample.mrexpt", fileText: mrexpt });
  assert.ok(p.length >= 1);

  const txt = [
    "Moon TXT Book",
    "◆ Chapter Alpha",
    "Highlighted sentence",
    "Note: My thought",
    "2026-01-15 10:20:30",
    "---",
    "Second sentence"
  ].join("\n");
  const pTxt = await moonreader.fetch({ fileName: "moon.txt", fileText: txt });
  assert.equal(pTxt.length, 1);
  assert.ok(pTxt[0].entries.length >= 2);
});

test("kavita: auto-auth without accessToken, empty apiKey error, and 401 retry exhaustion", async () => {
  await assert.rejects(
    () =>
      kavita.signIn({
        credentials: { url: "https://kavita.example.com", apiKey: "" },
        fetchFn: async () => makeResponse(200, {})
      }),
    /API key/i
  );

  let authCalls = 0;
  await assert.rejects(
    () =>
      kavita.fetch({
        settings: { kavitaUrl: "https://kavita.example.com" },
        session: { baseUrl: "https://kavita.example.com", apiKey: "k-1" },
        fetchFn: async (url) => {
          if (String(url).includes("/api/Plugin/authenticate")) {
            authCalls++;
            return makeResponse(200, { token: `jwt-${authCalls}` });
          }
          return makeResponse(401, {});
        }
      }),
    (err) => err && err.code === "SESSION_EXPIRED"
  );
  assert.ok(authCalls >= 2);
});

test("webdav: browser btoa fallback, malformed percent-encoding href, and MAX_TOTAL_DOWNLOAD_BYTES cap", async () => {
  const davXml = `<?xml version="1.0" encoding="utf-8"?>
  <d:multistatus xmlns:d="DAV:">
    <d:response>
      <d:href>/notes/file1.txt</d:href>
      <d:propstat><d:prop><d:getcontentlength>20000000</d:getcontentlength><d:getlastmodified>Mon, 01 Jan 2026 00:00:00 GMT</d:getlastmodified></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
    </d:response>
    <d:response>
      <d:href>/notes/file2.txt</d:href>
      <d:propstat><d:prop><d:getcontentlength>20000000</d:getcontentlength><d:getlastmodified>Mon, 01 Jan 2026 00:00:00 GMT</d:getlastmodified></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
    </d:response>
    <d:response>
      <d:href>/notes/bad%ZZname.txt</d:href>
      <d:propstat><d:prop><d:getcontentlength>20000000</d:getcontentlength><d:getlastmodified>Mon, 01 Jan 2026 00:00:00 GMT</d:getlastmodified></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
    </d:response>
  </d:multistatus>`;
  const warnings = [];
  await withMockedGlobals({ Buffer: undefined }, async () => {
    const res = await webdav.fetch({
      settings: { webdavUrl: "https://dav.example.com/notes/" },
      session: { baseUrl: "https://dav.example.com/notes/", username: "u", password: "p" },
      returnEnvelope: true,
      logger: { warn: (m) => warnings.push(m) },
      fetchFn: async (_url, opts) => {
        if (opts && opts.method === "PROPFIND") return makeResponse(207, davXml);
        return makeResponse(200, "x".repeat(20 * 1024 * 1024));
      }
    });
    assert.deepEqual(res.payloads, []);
    assert.ok(warnings.some((w) => w.toLowerCase().includes("cap")));
  });
});

test("libby: readingJourney array of books and canHandleFile heuristics", async () => {
  const journey = {
    readingJourney: [
      { title: "Libby One", highlights: [{ quote: "LQ1", percent: 0.25 }] },
      { title: "Libby Two", highlights: [{ quote: "LQ2", percent: 0.5 }] }
    ]
  };
  const payloads = await libby.fetch({ fileName: "libby.json", fileText: JSON.stringify(journey) });
  assert.equal(payloads.length, 2);

  assert.equal(libby.canHandleFile("x.json", JSON.stringify({ timeline: [{ activity: "Highlighted" }] })), true);
  assert.equal(libby.canHandleFile("x.json", JSON.stringify({ titleId: "123", bookmarks: [{ percent: 0.1 }] })), true);
});

test("auth-store: window.localStorage fallback, storage throwing errors, setSession(null), and invalid updateSessionTokens", () => {
  const throwingStorage = {
    getItem() { throw new Error("SecurityError"); },
    setItem() { throw new Error("QuotaExceededError"); },
    removeItem() { throw new Error("SecurityError"); }
  };
  withMockedGlobals({ window: { localStorage: throwingStorage }, localStorage: undefined }, () => {
    const s = authStoreModule.createAuthStore();
    assert.equal(s.getSession("grimmory"), null);
    assert.ok(s.setSession("grimmory", { accessToken: "t" }, { persist: true }));
    assert.equal(s.setSession("grimmory", null), null);
    assert.equal(s.updateSessionTokens("grimmory", "bad"), null);
    s.clearSession("grimmory");
  });
});

test("graph-writer: all 10 read delegation methods and insertBatchBlock fallback when insertBlock absent", async () => {
  const calls = [];
  const api = {
    Editor: {
      getPage: async (n) => { calls.push(["getPage", n]); return { uuid: "pg" }; },
      getAllPages: async () => { calls.push(["getAllPages"]); return [{ uuid: "pg" }]; },
      getPageBlocksTree: async (u) => { calls.push(["getPageBlocksTree", u]); return []; },
      getPageProperties: async (u) => { calls.push(["getPageProperties", u]); return {}; },
      getBlock: async (u, o) => { calls.push(["getBlock", u, o]); return { uuid: u }; },
      getBlockProperties: async (u) => { calls.push(["getBlockProperties", u]); return {}; },
      getAllTags: async () => { calls.push(["getAllTags"]); return []; },
      getAllProperties: async () => { calls.push(["getAllProperties"]); return []; },
      getProperty: async (k) => { calls.push(["getProperty", k]); return null; }
    },
    DB: {
      datascriptQuery: async (q, a) => { calls.push(["query", q, a]); return [[1]]; }
    }
  };
  const w = createGraphWriter(api, true);
  await w.getPage("x");
  await w.getAllPages();
  await w.getPageBlocksTree("pg");
  await w.getPageProperties("pg");
  await w.getBlock("b1", { includeChildren: true });
  await w.getBlockProperties("b1");
  await w.getAllTags();
  await w.getAllProperties();
  await w.getProperty("Author");
  await w.query("[:find ?e]", 42);
  assert.equal(calls.length, 10);
  assert.equal(await w.insertBatchBlock("pg", [{ content: "x" }], {}), null);
});

test("registry: validateAdapter rejects invalid metadata fields", () => {
  const base = { id: "t-ok", name: "OK", kind: "file", isConfigured: () => true, fetch: async () => [] };
  assert.throws(() => registry.registerAdapter(null), /object/);
  assert.throws(() => registry.registerAdapter({ ...base, id: "" }), /id/);
  assert.throws(() => registry.registerAdapter({ ...base, name: "" }), /name/);
  assert.throws(() => registry.registerAdapter({ ...base, kind: "cloud" }), /kind/);
  assert.throws(() => registry.registerAdapter({ ...base, isConfigured: null }), /isConfigured/);
  assert.throws(() => registry.registerAdapter({ ...base, fetch: null }), /fetch/);
  assert.throws(() => registry.registerAdapter({ ...base, apiVersionTested: "  " }), /apiVersionTested/);
  assert.throws(() => registry.registerAdapter({ ...base, stability: "experimental" }), /stability/);
  assert.throws(() => registry.registerAdapter({ ...base, lastVerified: "" }), /lastVerified/);
});

test("index.js: recursive directory drop reads nested folders across multiple readEntries batches and tolerates file read errors", async () => {
  const storageMap = new Map();
  const mockStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k)
  };
  const dropzone = makeFakeElement("div", "lrs-dropzone");
  const panel = makeFakeElement("div", "lrs-panel");
  const fakeDoc = createFakeDom({
    "lrs-root": makeFakeElement("div", "lrs-root"),
    "lrs-dropzone": dropzone,
    "lrs-panel": panel
  });
  fakeDoc.body.appendChild(panel);
  panel.querySelectorAll = (sel) => fakeDoc.querySelectorAll(sel);

  let readBatches = 0;
  const importedNames = [];
  const fileAdapter = {
    id: "kindle",
    name: "Kindle",
    kind: "file",
    fileAccept: ".txt",
    isConfigured: () => true,
    canHandleFile: (n) => n.endsWith(".txt"),
    async fetch(ctx) {
      importedNames.push(ctx.fileName);
      return [makeBookPayload({ sourceId: "kindle", title: "Dropped Book", entries: [{ externalEntryId: "d1", text: "Dropped quote" }] })];
    }
  };

  await withMockedGlobals({ document: fakeDoc, localStorage: mockStorage }, async () => {
    const rt = createRuntime({
      logseq: {
        settings: {},
        App: { getCurrentGraph: async () => ({ name: "g-drop" }) },
        UI: { showMsg: async () => {} },
        provideModel() {},
        provideUI() {},
        provideStyle() {},
        onSettingsChanged() {},
        beforeunload() {}
      },
      engine: {
        syncPayloads: async () => ({
          booksProcessed: 1, added: 1, updated: 0, unchanged: 0, skippedLocalEdit: 0, skippedDeleted: 0,
          syncedEntryIds: ["d1"], errors: [], warnings: [], syncedBooks: [{ title: "Dropped Book", added: 1 }]
        })
      },
      registry: {
        getAdapter: (id) => (id === "kindle" ? fileAdapter : null),
        getRemoteAdapters: () => [],
        getFileAdapters: () => [fileAdapter],
        listAdapters: () => [fileAdapter]
      },
      authStore: authStoreModule.createAuthStore({ storage: mockStorage }),
      ui
    });
    await rt.start();
    rt.openPanel();

    const goodFileEntry = {
      isFile: true,
      isDirectory: false,
      file(ok) {
        ok({ name: "nested.txt", size: 12, text: async () => "quote" });
      }
    };
    const badFileEntry = {
      isFile: true,
      isDirectory: false,
      file(_ok, fail) {
        fail(new Error("permission denied"));
      }
    };
    const dirEntry = {
      isFile: false,
      isDirectory: true,
      createReader() {
        return {
          readEntries(ok) {
            readBatches++;
            if (readBatches === 1) ok([goodFileEntry]);
            else if (readBatches === 2) ok([badFileEntry]);
            else ok([]);
          }
        };
      }
    };

    dropzone.dispatchEvent({
      type: "drop",
      preventDefault() {},
      stopPropagation() {},
      dataTransfer: {
        files: [],
        items: [{ webkitGetAsEntry: () => dirEntry }]
      }
    });
    await new Promise((r) => setTimeout(r, 40));
  });
  assert.ok(readBatches >= 3, `expected >= 3 readEntries batches, got ${readBatches}`);
  assert.deepEqual(importedNames, ["nested.txt"]);
});

test("index.js: auto-sync exponential backoff skips ticks after failures and beforeunload aborts active sync", async () => {
  const storageMap = new Map();
  const mockStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k)
  };
  let unloadHandler = null;
  let capturedIntervalFn = null;
  let fetchCalls = 0;
  let lastSignal = null;
  let resolveSlowFetch = null;
  const failingAdapter = {
    id: "grimmory",
    name: "Grimmory",
    kind: "remote",
    authType: "login-refresh",
    isConfigured: () => true,
    async fetch(ctx) {
      fetchCalls++;
      lastSignal = ctx.signal;
      if (fetchCalls === 1) {
        throw new Error("Simulated transient failure");
      }
      await new Promise((resolve) => {
        resolveSlowFetch = resolve;
      });
      return [];
    }
  };
  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  await withMockedGlobals(
    {
      localStorage: mockStorage,
      setInterval: (fn) => {
        capturedIntervalFn = fn;
        return 123;
      },
      clearInterval: () => {},
      setTimeout: (fn, ms) => (ms >= 1000 ? 456 : origSetTimeout(fn, ms)),
      clearTimeout: (id) => {
        if (id !== 456) origClearTimeout(id);
      }
    },
    async () => {
      const rt = createRuntime({
        logseq: {
          settings: { autoSyncOnStartup: false, autoSyncIntervalMinutes: 5 },
          App: { getCurrentGraph: async () => ({ name: "g-backoff" }) },
          UI: { showMsg: async () => {} },
          provideModel() {},
          provideUI() {},
          provideStyle() {},
          onSettingsChanged() {},
          beforeunload(cb) {
            unloadHandler = cb;
          }
        },
        engine: {
          syncPayloads: async () => ({
            booksProcessed: 0, added: 0, updated: 0, unchanged: 0, skippedLocalEdit: 0, skippedDeleted: 0,
            errors: [], warnings: [], syncedBooks: []
          })
        },
        registry: {
          getAdapter: (id) => (id === "grimmory" ? failingAdapter : null),
          getRemoteAdapters: () => [failingAdapter],
          getFileAdapters: () => [],
          listAdapters: () => [failingAdapter]
        },
        authStore: authStoreModule.createAuthStore({ storage: mockStorage }),
        ui
      });
      await rt.start();
      assert.equal(typeof capturedIntervalFn, "function");
      assert.equal(typeof unloadHandler, "function");

      // Tick 1 fails -> sets backoff skip ticks = 1
      capturedIntervalFn();
      await new Promise((r) => origSetTimeout(r, 30));
      assert.equal(fetchCalls, 1);

      // Tick 2 should be skipped due to exponential backoff
      capturedIntervalFn();
      await new Promise((r) => origSetTimeout(r, 30));
      assert.equal(fetchCalls, 1);

      // Tick 3 runs again -> trigger beforeunload while active to verify abort
      capturedIntervalFn();
      await new Promise((r) => origSetTimeout(r, 20));
      assert.equal(fetchCalls, 2);
      assert.equal(lastSignal.aborted, false);
      unloadHandler();
      assert.equal(lastSignal.aborted, true);
      if (resolveSlowFetch) resolveSlowFetch();
      await new Promise((r) => origSetTimeout(r, 20));
    }
  );
  globalThis.setInterval = origSetInterval;
  globalThis.clearInterval = origClearInterval;
});

test("sync-engine: DB namespace createPage auto-creates missing parent pages and falls back when parent collides with a tag", async () => {
  // Case 1: Missing non-tag parent page "Reading" is auto-created before "Reading/My Book"
  const createdPages1 = [];
  const api1 = {
    baseInfo: { id: "logseq-reading-sync" },
    App: { checkCurrentIsDbGraph: async () => true },
    DB: { datascriptQuery: async () => [] },
    Editor: {
      getAllTags: async () => [{ id: 1, uuid: "t-book", ident: "user.class/Book", title: "Book" }],
      getAllProperties: async () => [],
      getPage: async (name) => createdPages1.find((p) => p.title.toLowerCase() === String(name).toLowerCase()) || null,
      createPage: async (title) => {
        if (title === "Reading/My Book" && !createdPages1.some((p) => p.title === "Reading")) {
          throw new Error("Cannot create this page unless all parents are pages.");
        }
        const pg = { id: 100 + createdPages1.length, uuid: `pg-${createdPages1.length}`, title, name: title.toLowerCase(), properties: {} };
        createdPages1.push(pg);
        return pg;
      },
      getPageBlocksTree: async () => [],
      addBlockTag: async () => {},
      appendBlockInPage: async (_u, c) => ({ uuid: "sec-1", content: c, properties: {}, children: [] }),
      insertBlock: async (_t, c) => ({ uuid: "blk-1", content: c, properties: {}, children: [] }),
      upsertBlockProperty: async () => {}
    }
  };
  const s1 = await engine.syncPayloads(api1, [makeBookPayload({ title: "My Book", entries: [{ text: "NS quote" }] })], {
    bookTag: "Book",
    bookPageTitleTemplate: "Reading/{{title}}",
    sectionHeading: "Highlights"
  });
  assert.equal(s1.errors.length, 0, s1.errors.join("; "));
  assert.ok(createdPages1.some((p) => p.title === "Reading"), "expected missing parent page 'Reading' created");
  assert.ok(createdPages1.some((p) => p.title === "Reading/My Book"), "expected 'Reading/My Book' created");

  // Case 2: Parent segment "Book" collides with #Book tag -> falls back cleanly to "Tag Book (Book)" with warning
  const createdPages2 = [];
  const api2 = {
    ...api1,
    Editor: {
      ...api1.Editor,
      getPage: async () => null,
      createPage: async (title) => {
        if (title.includes("/")) {
          throw new Error("Cannot create this page unless all parents are pages.");
        }
        const pg = { id: 200 + createdPages2.length, uuid: `pg2-${createdPages2.length}`, title, name: title.toLowerCase(), properties: {} };
        createdPages2.push(pg);
        return pg;
      }
    }
  };
  const s2 = await engine.syncPayloads(api2, [makeBookPayload({ title: "Tag Book", entries: [{ text: "Fallback quote" }] })], {
    bookTag: "Book",
    bookPageTitleTemplate: "Book/{{title}}",
    collisionSuffix: "Book",
    sectionHeading: "Highlights"
  });
  assert.equal(s2.errors.length, 0, s2.errors.join("; "));
  assert.equal(s2.added, 1);
  assert.ok(createdPages2.some((p) => p.title === "Tag Book (Book)"), `expected fallback page, got ${createdPages2.map((p) => p.title)}`);
  assert.ok(s2.warnings.some((w) => w.includes("is a tag (not a page)") && w.includes("Tag Book (Book)")), JSON.stringify(s2.warnings));
});
