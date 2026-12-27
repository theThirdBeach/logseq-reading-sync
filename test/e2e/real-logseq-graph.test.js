import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import syncEngine from "../../src/sync-engine.js";
import kindleAdapter from "../../src/adapters/kindle.js";
import koreaderAdapter from "../../src/adapters/koreader.js";
import koboAdapter from "../../src/adapters/kobo.js";
import libbyAdapter from "../../src/adapters/libby.js";
import readestAdapter from "../../src/adapters/readest.js";
import moonreaderAdapter from "../../src/adapters/moonreader.js";
import genericJsonAdapter from "../../src/adapters/generic-json.js";
import grimmoryAdapter from "../../src/adapters/grimmory.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const FIXTURES_DIR = path.join(REPO_ROOT, "test", "fixtures");
function resolveLogseqCli() {
  if (process.env.LOGSEQ_CLI) return process.env.LOGSEQ_CLI;
  const pathDirs = String(process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, process.platform === "win32" ? "logseq.exe" : "logseq");
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {}
  }
  return path.join(os.homedir(), ".local", "bin", "logseq");
}

const LOGSEQ_CLI = resolveLogseqCli();
const GRAPH_NAME = "reading-sync-e2e";

function isLogseqCliAvailable() {
  try {
    fs.accessSync(LOGSEQ_CLI, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

const HAS_CLI = isLogseqCliAvailable();

function escapeEdnString(str) {
  return `"${String(str)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t")}"`;
}

function toEdn(value) {
  if (value === null || value === undefined) return "nil";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "nil";
  if (typeof value === "string") return escapeEdnString(value);
  if (Array.isArray(value)) return `[${value.map(toEdn).join(" ")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value).map(([k, v]) => {
      const kw = k.startsWith(":") ? k : `:${k}`;
      return `${kw} ${toEdn(v)}`;
    });
    return `{${entries.join(" ")}}`;
  }
  return "nil";
}

function stripColon(key) {
  return String(key == null ? "" : key).trim().replace(/^:+/, "");
}

function normalizeEntity(raw) {
  if (!raw || typeof raw !== "object") return null;
  const out = { ...raw };
  if (out.id == null && raw["db/id"] != null) out.id = raw["db/id"];
  if (out.uuid == null && raw["block/uuid"] != null) out.uuid = raw["block/uuid"];
  if (out.ident == null && raw["db/ident"] != null) out.ident = stripColon(raw["db/ident"]);
  if (out.title == null && raw["block/title"] != null) out.title = raw["block/title"];
  if (out.name == null && raw["block/name"] != null) out.name = raw["block/name"];
  if (out.originalName == null && out.title != null && out.name != null) {
    out.originalName = out.title;
  }
  if (out.content == null && raw["block/title"] != null) out.content = raw["block/title"];

  const props = {};
  for (const [k, v] of Object.entries(raw)) {
    if (
      k.startsWith("user.property/") ||
      k.startsWith("logseq.property") ||
      k.startsWith("plugin.property.") ||
      k === "block/tags"
    ) {
      props[k] = v;
      props[`:${k}`] = v;
    }
  }
  if (raw["block/properties"] && typeof raw["block/properties"] === "object") {
    Object.assign(props, raw["block/properties"]);
  }
  out.properties = props;
  if (out["block/properties"] == null && Object.keys(props).length > 0) {
    out["block/properties"] = props;
  }
  return out;
}

function extractResultId(parsed) {
  const res = parsed && parsed.data && parsed.data.result;
  if (Array.isArray(res) && res.length > 0) {
    const first = res[0];
    if (typeof first === "number") return first;
    if (first && typeof first === "object" && first["db/id"] != null) return first["db/id"];
  }
  if (typeof res === "number") return res;
  if (res && typeof res === "object" && typeof res.id === "number") return res.id;
  if (res && typeof res === "object" && typeof res["db/id"] === "number") return res["db/id"];
  return null;
}

/**
 * Creates a faithful CLI-backed Logseq plugin API shim targeting an isolated
 * temp `--root-dir`. Never touches ~/logseq.
 */
function createCliLogseqShim(rootDir, graphName) {
  const idByUuid = new Map();
  const isPageById = new Map();
  const propByKey = new Map();
  const tagById = new Map();

  function runCli(args, { output = "json" } = {}) {
    const fullArgs = [...args, "--root-dir", rootDir, "-g", graphName];
    if (output) fullArgs.push("-o", output);
    const stdout = execFileSync(LOGSEQ_CLI, fullArgs, {
      encoding: "utf8",
      maxBuffer: 25 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"]
    });
    if (output !== "json") return stdout;
    const trimmed = String(stdout || "").trim();
    if (!trimmed) return { status: "ok", data: null };
    const parsed = JSON.parse(trimmed);
    if (parsed && parsed.status === "error") {
      const msg = (parsed.error && parsed.error.message) || JSON.stringify(parsed.error);
      throw new Error(`Logseq CLI error (${args.join(" ")}): ${msg}`);
    }
    return parsed;
  }

  function rememberEntity(entity) {
    if (!entity || typeof entity !== "object") return entity;
    const id = entity.id ?? entity["db/id"];
    const uuid = entity.uuid ?? entity["block/uuid"];
    if (id != null && uuid) idByUuid.set(String(uuid), id);
    if (id != null) {
      if (entity["block/name"] || entity.name) isPageById.set(id, true);
    }
    return entity;
  }

  function queryRaw(query, inputs) {
    const args = ["query", "--query", query];
    if (Array.isArray(inputs) && inputs.length > 0) {
      args.push("--inputs", toEdn(inputs));
    }
    const res = runCli(args);
    return (res && res.data && Array.isArray(res.data.result) && res.data.result) || [];
  }

  function pullById(id) {
    if (id == null || !Number.isFinite(Number(id))) return null;
    const rows = queryRaw("[:find (pull ?e [*]) :in $ ?id :where [(identity ?id) ?e]]", [
      Number(id)
    ]);
    if (!rows.length || !rows[0] || !rows[0][0]) return null;
    return rememberEntity(normalizeEntity(rows[0][0]));
  }

  function resolveId(uuidOrId) {
    if (typeof uuidOrId === "number") return uuidOrId;
    const key = String(uuidOrId || "");
    if (/^\d+$/.test(key)) return Number(key);
    if (idByUuid.has(key)) return idByUuid.get(key);
    // Fallback: query by UUID string (works in CLI via #uuid literal or exact match)
    const rows = queryRaw(
      `[:find (pull ?e [:db/id :block/uuid :block/name]) :where [?e :block/uuid #uuid "${key}"]]`
    );
    if (rows.length && rows[0] && rows[0][0]) {
      const ent = rememberEntity(normalizeEntity(rows[0][0]));
      return ent.id;
    }
    return null;
  }

  function refreshPropertyCache() {
    const res = runCli(["list", "property", "--include-built-in"]);
    const items = (res && res.data && Array.isArray(res.data.items) && res.data.items) || [];
    const normalized = items.map((item) => {
      const ent = rememberEntity(normalizeEntity(item));
      if (ent.ident) propByKey.set(ent.ident.toLowerCase(), ent);
      if (ent.title) propByKey.set(ent.title.toLowerCase(), ent);
      if (ent.name) propByKey.set(ent.name.toLowerCase(), ent);
      return ent;
    });
    return normalized;
  }

  function resolvePropertyIdent(key) {
    const clean = stripColon(key);
    if (!clean) return clean;
    if (clean.includes("/")) return clean;
    let found = propByKey.get(clean.toLowerCase());
    if (!found) {
      refreshPropertyCache();
      found = propByKey.get(clean.toLowerCase());
    }
    return (found && found.ident) || clean;
  }

  function refreshTagCache() {
    const res = runCli(["list", "tag", "--include-built-in", "--with-properties"]);
    const items = (res && res.data && Array.isArray(res.data.items) && res.data.items) || [];
    return items.map((item) => {
      const ent = rememberEntity(normalizeEntity(item));
      if (ent.id != null) tagById.set(ent.id, ent);
      if (ent.uuid) tagById.set(String(ent.uuid), ent);
      return ent;
    });
  }

  function encodePropertyMap(propsObj) {
    const out = {};
    for (const [rawKey, rawVal] of Object.entries(propsObj || {})) {
      if (rawVal === undefined || rawVal === null) continue;
      const ident = resolvePropertyIdent(rawKey);
      out[ident] = rawVal;
    }
    return out;
  }

  async function upsertBlockProperty(uuid, key, value, opts) {
    const id = resolveId(uuid);
    if (id == null) {
      throw new Error(`Cannot resolve entity id for upsertBlockProperty: ${uuid}`);
    }
    const entity = pullById(id);
    const isPage = Boolean(entity && (entity["block/name"] || entity.name || isPageById.get(id)));
    const ident = resolvePropertyIdent(key);

    // Ensure entityId properties pass numeric IDs or arrays of numeric IDs
    let encodedVal = value;
    if (opts && opts.entityId) {
      if (Array.isArray(value)) {
        encodedVal = value.map((v) => (typeof v === "number" ? v : Number(v)));
      } else {
        encodedVal = typeof value === "number" ? value : Number(value);
      }
    }

    const updateEdn = toEdn({ [ident]: encodedVal });
    const cmd = isPage ? ["upsert", "page"] : ["upsert", "block"];
    runCli([...cmd, "--id", String(id), "--update-properties", updateEdn]);
    return undefined;
  }

  async function insertBlock(targetUuid, content, opts = {}) {
    const targetId = resolveId(targetUuid);
    if (targetId == null) {
      throw new Error(`Cannot resolve targetUuid for insertBlock: ${targetUuid}`);
    }
    const targetEntity = pullById(targetId);
    const isPage = Boolean(targetEntity && (targetEntity["block/name"] || targetEntity.name));
    const args = ["upsert", "block"];
    if (isPage) {
      args.push("--target-page", String(targetEntity.title || targetEntity.name));
    } else {
      args.push("--target-id", String(targetId));
    }
    const pos = opts.sibling ? "sibling" : opts.before ? "first-child" : "last-child";
    args.push("--pos", pos, "--content", String(content == null ? "" : content));
    const res = runCli(args);
    const createdId = extractResultId(res);
    return createdId != null ? pullById(createdId) : null;
  }

  async function insertBatchItem(targetUuid, item, insertOpts) {
    const created = await insertBlock(targetUuid, item.content, insertOpts);
    if (created && created.uuid && item.properties) {
      for (const [k, v] of Object.entries(item.properties)) {
        await upsertBlockProperty(created.uuid, k, v);
      }
    }
    if (created && created.uuid && Array.isArray(item.children) && item.children.length > 0) {
      const children = [];
      for (const child of item.children) {
        const cc = await insertBatchItem(created.uuid, child, { sibling: false });
        if (cc) children.push(cc);
      }
      created.children = children;
    }
    return created;
  }

  const logseqApi = {
    baseInfo: { id: "logseq-reading-sync" },
    settings: {},
    runCli,
    queryRaw,
    pullById,
    resolveId,
    App: {
      async checkCurrentIsDbGraph() {
        return true;
      },
      async getCurrentGraph() {
        return { name: graphName, path: path.join(rootDir, "graphs", graphName) };
      },
      async getUserConfigs() {
        return { preferredFormat: "markdown", preferredDateFormat: "MMM do, yyyy" };
      }
    },
    DB: {
      async datascriptQuery(query, ...args) {
        return queryRaw(query, args);
      }
    },
    Editor: {
      async getAllTags() {
        return refreshTagCache();
      },
      async getAllProperties() {
        return refreshPropertyCache();
      },
      async getProperty(key) {
        const clean = stripColon(key).toLowerCase();
        const all = refreshPropertyCache();
        return (
          all.find(
            (p) =>
              (p.ident && p.ident.toLowerCase() === clean) ||
              (p.title && p.title.toLowerCase() === clean) ||
              (p.name && p.name.toLowerCase() === clean)
          ) || null
        );
      },
      async getPage(nameOrUuid) {
        if (typeof nameOrUuid === "number") {
          return pullById(nameOrUuid);
        }
        const str = String(nameOrUuid || "").trim();
        if (!str) return null;
        if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str)) {
          const id = resolveId(str);
          return id != null ? pullById(id) : null;
        }
        const rows = queryRaw(
          "[:find (pull ?p [*]) :in $ ?name :where [?p :block/name ?name]]",
          [str.toLowerCase()]
        );
        if (!rows.length || !rows[0] || !rows[0][0]) return null;
        const ent = rememberEntity(normalizeEntity(rows[0][0]));
        isPageById.set(ent.id, true);
        return ent;
      },
      async getAllPages() {
        const res = runCli(["list", "page"]);
        const items = (res && res.data && Array.isArray(res.data.items) && res.data.items) || [];
        return items.map((item) => {
          const ent = rememberEntity(normalizeEntity(item));
          if (ent.id != null) isPageById.set(ent.id, true);
          return ent;
        });
      },
      async getPageBlocksTree(pageUuid) {
        const pageId = resolveId(pageUuid);
        if (pageId == null) return [];
        const rows = queryRaw(
          "[:find (pull ?b [*]) :in $ ?pid :where [?b :block/page ?pid]]",
          [pageId]
        );
        const byId = new Map();
        for (const row of rows) {
          const raw = row && row[0];
          if (!raw) continue;
          const ent = rememberEntity(normalizeEntity(raw));
          ent.children = [];
          byId.set(ent.id, ent);
        }
        const roots = [];
        for (const ent of byId.values()) {
          const parentRef = ent["block/parent"];
          const parentId = parentRef && typeof parentRef === "object" ? parentRef["db/id"] : parentRef;
          if (parentId != null && parentId !== pageId && byId.has(parentId)) {
            byId.get(parentId).children.push(ent);
          } else {
            roots.push(ent);
          }
        }
        const sortByOrder = (list) => {
          list.sort((a, b) => String(a["block/order"] || "").localeCompare(String(b["block/order"] || "")));
          for (const node of list) {
            if (node.children.length > 0) sortByOrder(node.children);
          }
        };
        sortByOrder(roots);
        return roots;
      },
      async getPageProperties(pageUuidOrName) {
        const page = await this.getPage(pageUuidOrName);
        return (page && page.properties) || null;
      },
      async getBlock(uuid, opts = {}) {
        const id = resolveId(uuid);
        if (id == null) return null;
        const blk = pullById(id);
        if (!blk) return null;
        if (opts && opts.includeChildren) {
          const rows = queryRaw(
            "[:find (pull ?c [*]) :in $ ?pid :where [?c :block/parent ?pid]]",
            [id]
          );
          const children = [];
          for (const row of rows) {
            const raw = row && row[0];
            if (!raw) continue;
            const child = rememberEntity(normalizeEntity(raw));
            child.children = [];
            children.push(child);
          }
          children.sort((a, b) =>
            String(a["block/order"] || "").localeCompare(String(b["block/order"] || ""))
          );
          blk.children = children;
        }
        return blk;
      },
      async getBlockProperties(uuid) {
        const blk = await this.getBlock(uuid);
        return (blk && blk.properties) || null;
      },
      async createPage(name, properties = {}) {
        const args = ["upsert", "page", "--page", String(name)];
        const encoded = encodePropertyMap(properties);
        if (Object.keys(encoded).length > 0) {
          args.push("--update-properties", toEdn(encoded));
        }
        const res = runCli(args);
        const pageId = extractResultId(res);
        const page = pageId != null ? pullById(pageId) : await this.getPage(name);
        if (page && page.id != null) isPageById.set(page.id, true);
        return page;
      },
      async createTag(tagName) {
        const res = runCli(["upsert", "tag", "--name", String(tagName)]);
        const tagId = extractResultId(res);
        if (tagId != null) {
          const tag = pullById(tagId);
          if (tag) {
            tagById.set(tag.id, tag);
            if (tag.uuid) tagById.set(String(tag.uuid), tag);
          }
          return tag;
        }
        return null;
      },
      async upsertProperty(key, schema = {}) {
        const cleanKey = stripColon(key);
        const all = refreshPropertyCache();
        const existing = all.find(
          (p) =>
            (p.ident && p.ident.toLowerCase() === cleanKey.toLowerCase()) ||
            (p.title && p.title.toLowerCase() === cleanKey.toLowerCase())
        );
        if (existing && (existing["logseq.property/built-in?"] || String(existing.ident || "").startsWith("logseq.property"))) {
          return existing;
        }
        const args = ["upsert", "property", "--name", cleanKey];
        if (schema && schema.type) {
          args.push("--type", String(schema.type));
        }
        if (schema && schema.cardinality) {
          args.push("--cardinality", String(schema.cardinality));
        }
        if (schema && schema.hide === true) {
          args.push("--hide", "true");
        }
        const res = runCli(args);
        const propId = extractResultId(res);
        refreshPropertyCache();
        return propId != null ? pullById(propId) : null;
      },
      async addTagProperty(tagUuidOrId, propIdent) {
        const tagId = resolveId(tagUuidOrId);
        if (tagId == null) return undefined;
        runCli([
          "upsert",
          "tag",
          "--id",
          String(tagId),
          "--add-properties",
          toEdn([stripColon(propIdent)])
        ]);
        return undefined;
      },
      async addBlockTag(blockUuid, tagUuidOrId) {
        const blockId = resolveId(blockUuid);
        if (blockId == null) return undefined;
        let tagEnt = tagById.get(tagUuidOrId) || tagById.get(String(tagUuidOrId));
        if (!tagEnt) {
          refreshTagCache();
          tagEnt = tagById.get(tagUuidOrId) || tagById.get(String(tagUuidOrId));
        }
        const tagTitle = (tagEnt && (tagEnt.title || tagEnt.ident)) || String(tagUuidOrId);
        const entity = pullById(blockId);
        const isPage = Boolean(entity && (entity["block/name"] || entity.name || isPageById.get(blockId)));
        const cmd = isPage ? ["upsert", "page"] : ["upsert", "block"];
        runCli([...cmd, "--id", String(blockId), "--update-tags", toEdn([tagTitle])]);
        return undefined;
      },
      insertBlock,
      async insertBatchBlock(srcBlock, batch, opts = {}) {
        const items = Array.isArray(batch) ? batch : batch ? [batch] : [];
        const results = [];
        for (const item of items) {
          const created = await insertBatchItem(srcBlock, item, {
            sibling: opts.sibling === true,
            before: opts.before === true
          });
          if (created) results.push(created);
        }
        return results;
      },
      async appendBlockInPage(pageUuid, content) {
        return insertBlock(pageUuid, content, { sibling: false, before: false });
      },
      async prependBlockInPage(pageUuid, content) {
        return insertBlock(pageUuid, content, { sibling: false, before: true });
      },
      async updateBlock(uuid, content) {
        const id = resolveId(uuid);
        if (id == null) {
          throw new Error(`Cannot resolve block id for updateBlock: ${uuid}`);
        }
        runCli(["upsert", "block", "--id", String(id), "--content", String(content == null ? "" : content)]);
        return pullById(id);
      },
      upsertBlockProperty
    }
  };

  return logseqApi;
}

function readFixture(relPath) {
  return fs.readFileSync(path.join(FIXTURES_DIR, relPath), "utf8");
}

function startMockGrimmoryServer(fixtureData) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      res.setHeader("Content-Type", "application/json");
      if (req.method === "POST" && url.pathname === "/api/v1/auth/login") {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk;
        });
        req.on("end", () => {
          res.writeHead(200);
          res.end(
            JSON.stringify({
              accessToken: "mock-e2e-access-token",
              refreshToken: "mock-e2e-refresh-token",
              expiresIn: 3600
            })
          );
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/v1/notebook/export") {
        res.writeHead(200);
        res.end(JSON.stringify(fixtureData));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/v1/books/batch") {
        res.writeHead(200);
        res.end(
          JSON.stringify([
            {
              id: 42,
              title: "A Philosophy of Software Design",
              authors: ["John Ousterhout"],
              isbn13: "9781732102217",
              publishedDate: "2018"
            }
          ])
        );
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/v1/books") {
        res.writeHead(200);
        res.end(
          JSON.stringify({
            content: [
              {
                id: 42,
                title: "A Philosophy of Software Design",
                authors: ["John Ousterhout"],
                isbn13: "9781732102217",
                publishedDate: "2018"
              }
            ],
            totalElements: 1
          })
        );
        return;
      }
      res.writeHead(404);
      res.end(JSON.stringify({ error: `Unmocked endpoint: ${url.pathname}` }));
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function baseSettings(overrides = {}) {
  return {
    bookTag: "Book",
    authorProperty: "Author",
    yearProperty: "Year",
    urlProperty: "External URL",
    citationProperty: "Citation",
    statusProperty: "Status",
    isbnProperty: "ISBN",
    createMissingMetadataProperties: true,
    quoteStyle: "quote-tag",
    quoteTag: "Quote",
    locationProperty: "Location",
    sourceProperty: "Source",
    processedProperty: "Processed?",
    groupByChapter: true,
    sectionHeading: "Highlights",
    insertAt: "bottom",
    bookPageTitleTemplate: "{{title}}",
    preserveUserEdits: true,
    skipDeletedEntries: true,
    includeBookmarks: false,
    ...overrides
  };
}

describe("Real Logseq 2.0.4 DB graph E2E", { skip: !HAS_CLI && "Logseq CLI not executable" }, () => {
  let tmpRoot;
  let logseqApi;
  let mockGrimmory;
  const tombstones = new Set();
  let multiSourcePayloads = [];
  let kindlePayload;

  before(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lrs-e2e-"));
    execFileSync(
      LOGSEQ_CLI,
      ["graph", "create", "--root-dir", tmpRoot, "--graph", GRAPH_NAME, "-o", "json"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
    );
    logseqApi = createCliLogseqShim(tmpRoot, GRAPH_NAME);

    const grimmoryFixture = JSON.parse(readFixture("grimmory/notebook-export.json"));
    mockGrimmory = await startMockGrimmoryServer(grimmoryFixture);

    // Prepare real fixtures from all required sources
    const [
      kindlePayloads,
      koreaderPayloads,
      koboPayloads,
      libbyPayloads,
      readestPayloads,
      moonPayloads,
      genericV1Payloads,
      w3cPayloads
    ] = await Promise.all([
      kindleAdapter.fetch({ fileName: "My Clippings.txt", fileText: readFixture("kindle/my-clippings.txt") }),
      koreaderAdapter.fetch({ fileName: "export.json", fileText: readFixture("koreader/export.json") }),
      koboAdapter.fetch({ fileName: "sample.annot", fileText: readFixture("kobo/sample.annot") }),
      libbyAdapter.fetch({ fileName: "reading-journey.json", fileText: readFixture("libby/reading-journey.json") }),
      readestAdapter.fetch({ fileName: "export.json", fileText: readFixture("readest/export.json") }),
      moonreaderAdapter.fetch({ fileName: "sample.mrexpt", fileText: readFixture("moonreader/sample.mrexpt") }),
      genericJsonAdapter.fetch({ fileName: "reading-sync-v1.json", fileText: readFixture("generic-json/reading-sync-v1.json") }),
      genericJsonAdapter.fetch({ fileName: "w3c-annotations.jsonld", fileText: readFixture("generic-json/w3c-annotations.jsonld") })
    ]);

    const grimmoryRes = await grimmoryAdapter.fetch({
      settings: {
        grimmoryUrl: mockGrimmory.baseUrl,
        grimmoryUsername: "reader@example.com",
        grimmoryIncludeHighlights: true,
        grimmoryIncludeNotes: true,
        grimmoryIncludeBookmarks: false
      },
      session: {
        baseUrl: mockGrimmory.baseUrl,
        username: "reader@example.com",
        accessToken: "mock-e2e-access-token",
        refreshToken: "mock-e2e-refresh-token",
        expires: Date.now() + 3600 * 1000
      }
    });
    const grimmoryPayloads = Array.isArray(grimmoryRes) ? grimmoryRes : grimmoryRes.payloads || [];

    kindlePayload = kindlePayloads[0];
    multiSourcePayloads = [
      ...kindlePayloads,
      ...koreaderPayloads,
      ...koboPayloads,
      ...libbyPayloads,
      ...readestPayloads,
      ...moonPayloads,
      ...genericV1Payloads,
      ...w3cPayloads,
      ...grimmoryPayloads
    ];
  });

  after(async () => {
    if (mockGrimmory && mockGrimmory.server) {
      await new Promise((resolve) => mockGrimmory.server.close(resolve));
    }
    if (tmpRoot) {
      try {
        execFileSync(LOGSEQ_CLI, ["server", "stop", "--root-dir", tmpRoot, "-g", GRAPH_NAME], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"]
        });
      } catch {
        // Server may already be stopped
      }
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  function countUserPagesAndBlocks() {
    const pages = logseqApi
      .queryRaw("[:find (pull ?p [:db/id :block/title :block/name]) :where [?p :block/name _]]")
      .map((r) => r[0])
      .filter((p) => {
        const title = String(p["block/title"] || "");
        return !["Contents", "Library"].includes(title) && !String(p["block/name"] || "").startsWith("logseq.");
      });
    const blocks = logseqApi.queryRaw(
      "[:find (pull ?b [:db/id :block/title]) :where [?b :block/page _]]"
    );
    return { pages, blockCount: blocks.length };
  }

  it("1. dry-run preview reports accurate counts and writes ZERO pages/blocks to the real DB graph", async () => {
    const beforeCounts = countUserPagesAndBlocks();
    const preview = await syncEngine.syncPayloads(
      logseqApi,
      [kindlePayload],
      baseSettings(),
      { dryRun: true, tombstoneSyncIds: tombstones }
    );

    assert.ok(preview.added >= 1, `expected preview.added >= 1, got ${preview.added}`);
    assert.ok(Array.isArray(preview.sampleNotes) && preview.sampleNotes.length >= 1, "expected sampleNotes");
    assert.equal(preview.errors.length, 0, `unexpected preview errors: ${preview.errors.join("; ")}`);

    const afterCounts = countUserPagesAndBlocks();
    assert.equal(afterCounts.blockCount, beforeCounts.blockCount, "dry-run must write zero blocks");
    assert.equal(afterCounts.pages.length, beforeCounts.pages.length, "dry-run must write zero pages");
  });

  it("2. real schema resolution creates #Book, tracking props, metadata props, and reuses built-in #Quote & External URL", async () => {
    const stats = await syncEngine.syncPayloads(
      logseqApi,
      [kindlePayload],
      baseSettings(),
      { dryRun: false, tombstoneSyncIds: tombstones }
    );
    assert.equal(stats.errors.length, 0, `errors: ${stats.errors.join("; ")}`);
    assert.ok(stats.added >= 1);
    for (const id of stats.syncedEntryIds || []) tombstones.add(id);

    const tags = await logseqApi.Editor.getAllTags();
    assert.ok(tags.some((t) => t.title === "Book"), "expected #Book tag in real DB graph");
    assert.ok(tags.some((t) => t.ident === "logseq.class/Quote-block"), "expected built-in #Quote tag");

    const props = await logseqApi.Editor.getAllProperties();
    const titles = new Set(props.map((p) => p.title));
    for (const required of ["Author", "Year", "Citation", "Status", "Processed?", "reading-sync-id", "reading-sync-hash", "reading-sync-rendered-hash", "reading-sync-role"]) {
      assert.ok(titles.has(required), `expected property "${required}" in real DB graph`);
    }
    assert.ok(
      props.some((p) => p.ident === "logseq.property.asset/external-url"),
      "expected built-in External URL property"
    );
  });

  it("3. real multi-source import writes real pages, tags, chapters, and #Quote blocks from all 9 sources", async () => {
    assert.ok(multiSourcePayloads.length >= 9, `expected >= 9 payloads, got ${multiSourcePayloads.length}`);
    const stats = await syncEngine.syncPayloads(
      logseqApi,
      multiSourcePayloads,
      baseSettings(),
      { dryRun: false, tombstoneSyncIds: tombstones }
    );
    assert.equal(stats.errors.length, 0, `multi-source errors: ${stats.errors.join("; ")}`);
    assert.ok(stats.added >= 10, `expected >= 10 added across sources, got ${stats.added}`);
    for (const id of stats.syncedEntryIds || []) tombstones.add(id);

    const expectedPages = [
      "Atomic Habits",
      "Meditations",
      'War & Peace "Annotated"',
      "The Dispossessed",
      "Thinking, Fast and Slow",
      "Sapiens",
      "Designing Data-Intensive Applications",
      "The Design of Everyday Things",
      "A Philosophy of Software Design"
    ];

    for (const title of expectedPages) {
      const page = await logseqApi.Editor.getPage(title);
      assert.ok(page, `expected page "${title}" in real DB graph`);
      const showRes = logseqApi.runCli(["show", "--page", title]);
      const root = showRes && showRes.data && showRes.data.root;
      assert.ok(root, `expected logseq show output for "${title}"`);
      const children = Array.isArray(root["block/children"]) ? root["block/children"] : [];
      assert.ok(children.length >= 1, `expected blocks on "${title}"`);
      const tagTitles = (root["block/tags"] || []).map((t) => t["block/title"]);
      assert.ok(tagTitles.includes("Book"), `expected #Book tag on "${title}", got ${JSON.stringify(tagTitles)}`);
    }

    const quoteBlocks = logseqApi.queryRaw(
      "[:find (pull ?b [:db/id :block/title]) :where [?b :block/tags :logseq.class/Quote-block]]"
    );
    assert.ok(quoteBlocks.length >= 10, `expected >= 10 #Quote blocks in real DB graph, got ${quoteBlocks.length}`);
  });

  it("4. idempotent re-sync adds 0 entries and creates 0 duplicates in the real DB graph", async () => {
    const beforeBlocks = logseqApi.queryRaw("[:find ?b :where [?b :block/page _]]").length;
    const stats = await syncEngine.syncPayloads(
      logseqApi,
      multiSourcePayloads,
      baseSettings(),
      { dryRun: false, tombstoneSyncIds: tombstones }
    );
    assert.equal(stats.errors.length, 0, `re-sync errors: ${stats.errors.join("; ")}`);
    assert.equal(stats.added, 0, `expected 0 added on re-sync, got ${stats.added}`);
    assert.equal(stats.updated, 0, `expected 0 updated on re-sync, got ${stats.updated}`);
    const afterBlocks = logseqApi.queryRaw("[:find ?b :where [?b :block/page _]]").length;
    assert.equal(afterBlocks, beforeBlocks, "re-sync must not create duplicate blocks");
  });

  it("5. user local edit in real DB graph is preserved (skippedLocalEdit) when remote entry updates", async () => {
    const editSyncId = "e2e-edit:HIGHLIGHT:1";
    const initial = {
      book: {
        sourceId: "e2e-edit",
        externalBookId: "e2e-edit:book:1",
        title: "E2E Sync Behavior Book",
        authors: ["Ada Lovelace"]
      },
      entries: [
        {
          syncId: editSyncId,
          entryType: "HIGHLIGHT",
          text: "Original quote from source.",
          note: "",
          chapter: "Chapter 1",
          createdAt: "2026-05-01T10:00:00Z"
        }
      ]
    };

    const s1 = await syncEngine.syncPayloads(logseqApi, [initial], baseSettings(), {
      dryRun: false,
      tombstoneSyncIds: tombstones
    });
    assert.equal(s1.added, 1);
    for (const id of s1.syncedEntryIds || []) tombstones.add(id);

    const props = await logseqApi.Editor.getAllProperties();
    const sidIdent = props.find((p) => p.title === "reading-sync-id").ident;
    const rows = logseqApi.queryRaw(
      `[:find (pull ?b [:db/id :block/title]) :where [?b :${sidIdent} "${editSyncId}"]]`
    );
    assert.equal(rows.length, 1);
    const blockId = rows[0][0]["db/id"];

    // Simulate user editing block directly in real Logseq DB graph
    logseqApi.runCli([
      "upsert",
      "block",
      "--id",
      String(blockId),
      "--content",
      "User customized quote text."
    ]);

    const updated = {
      book: initial.book,
      entries: [
        {
          ...initial.entries[0],
          text: "Remote updated quote text."
        }
      ]
    };
    const s2 = await syncEngine.syncPayloads(logseqApi, [updated], baseSettings(), {
      dryRun: false,
      tombstoneSyncIds: tombstones
    });
    assert.equal(s2.skippedLocalEdit, 1, `expected skippedLocalEdit=1, got ${JSON.stringify(s2)}`);
    assert.equal(s2.updated, 0);

    const after = logseqApi.pullById(blockId);
    assert.equal(after.title, "User customized quote text.", "user local edit must be preserved");
  });

  it("6. remote update on unedited block updates cleanly in the real DB graph", async () => {
    const syncId = "e2e-update:HIGHLIGHT:1";
    const initial = {
      book: {
        sourceId: "e2e-edit",
        externalBookId: "e2e-edit:book:1",
        title: "E2E Sync Behavior Book",
        authors: ["Ada Lovelace"]
      },
      entries: [
        {
          syncId,
          entryType: "HIGHLIGHT",
          text: "First version of unedited quote.",
          note: "",
          chapter: "Chapter 1",
          createdAt: "2026-05-02T10:00:00Z"
        }
      ]
    };

    const s1 = await syncEngine.syncPayloads(logseqApi, [initial], baseSettings(), {
      dryRun: false,
      tombstoneSyncIds: tombstones
    });
    assert.equal(s1.added, 1);
    for (const id of s1.syncedEntryIds || []) tombstones.add(id);

    const updated = {
      book: initial.book,
      entries: [
        {
          ...initial.entries[0],
          text: "Second version from remote source."
        }
      ]
    };
    const s2 = await syncEngine.syncPayloads(logseqApi, [updated], baseSettings(), {
      dryRun: false,
      tombstoneSyncIds: tombstones
    });
    assert.equal(s2.updated, 1, `expected updated=1, got ${JSON.stringify(s2)}`);

    const props = await logseqApi.Editor.getAllProperties();
    const sidIdent = props.find((p) => p.title === "reading-sync-id").ident;
    const rows = logseqApi.queryRaw(
      `[:find (pull ?b [:db/id :block/title]) :where [?b :${sidIdent} "${syncId}"]]`
    );
    assert.equal(rows.length, 1);
    assert.ok(
      String(rows[0][0]["block/title"] || "").includes("Second version from remote source."),
      `expected updated text, got: ${rows[0][0]["block/title"]}`
    );
  });

  it("7. deleted block stays deleted under always-on tombstones and re-imports after clearing tombstones", async () => {
    const syncId = "e2e-del:HIGHLIGHT:1";
    const payload = {
      book: {
        sourceId: "e2e-edit",
        externalBookId: "e2e-edit:book:1",
        title: "E2E Sync Behavior Book",
        authors: ["Ada Lovelace"]
      },
      entries: [
        {
          syncId,
          entryType: "HIGHLIGHT",
          text: "Block the user will delete in Logseq.",
          note: "",
          chapter: "Chapter 2",
          createdAt: "2026-05-03T10:00:00Z"
        }
      ]
    };

    const s1 = await syncEngine.syncPayloads(logseqApi, [payload], baseSettings(), {
      dryRun: false,
      tombstoneSyncIds: tombstones
    });
    assert.equal(s1.added, 1);
    for (const id of s1.syncedEntryIds || []) tombstones.add(id);

    const props = await logseqApi.Editor.getAllProperties();
    const sidIdent = props.find((p) => p.title === "reading-sync-id").ident;
    const rows = logseqApi.queryRaw(
      `[:find (pull ?b [:db/id]) :where [?b :${sidIdent} "${syncId}"]]`
    );
    assert.equal(rows.length, 1);
    const blockId = rows[0][0]["db/id"];

    // Simulate user deleting the block in Logseq via CLI
    logseqApi.runCli(["remove", "block", "--id", String(blockId)]);
    const afterRemove = logseqApi.queryRaw(
      `[:find (pull ?b [:db/id]) :where [?b :${sidIdent} "${syncId}"]]`
    );
    assert.equal(afterRemove.length, 0, "block should be gone after CLI remove");

    // Re-sync with always-on tombstone: must stay deleted
    const s2 = await syncEngine.syncPayloads(logseqApi, [payload], baseSettings({ skipDeletedEntries: true }), {
      dryRun: false,
      tombstoneSyncIds: tombstones
    });
    assert.equal(s2.skippedDeleted, 1, `expected skippedDeleted=1, got ${JSON.stringify(s2)}`);
    assert.equal(s2.added, 0);

    // Clear tombstone and re-sync: must re-import cleanly
    tombstones.delete(syncId);
    const s3 = await syncEngine.syncPayloads(logseqApi, [payload], baseSettings({ skipDeletedEntries: true }), {
      dryRun: false,
      tombstoneSyncIds: tombstones
    });
    assert.equal(s3.added, 1, `expected re-import added=1, got ${JSON.stringify(s3)}`);
    const restored = logseqApi.queryRaw(
      `[:find (pull ?b [:db/id]) :where [?b :${sidIdent} "${syncId}"]]`
    );
    assert.equal(restored.length, 1, "block should be restored after clearing tombstones");
  });

  it("8. hostile macro/embed/javascript link payloads are safely neutralized in the real DB graph", async () => {
    const syncId = "e2e-sec:HIGHLIGHT:1";
    const hostile = {
      book: {
        sourceId: "e2e-sec",
        externalBookId: "e2e-sec:book:1",
        title: "E2E Security Book",
        authors: ["Security Tester"]
      },
      entries: [
        {
          syncId,
          entryType: "HIGHLIGHT",
          text: "Hostile {{embed ((12345678-1234-1234-1234-1234567890ab))}} and {{query (todo DOING)}} and [bad](javascript:alert(1)).",
          note: "Check {{renderer :foo}} safety",
          chapter: "Chapter 1",
          createdAt: "2026-05-04T10:00:00Z"
        }
      ]
    };

    const stats = await syncEngine.syncPayloads(logseqApi, [hostile], baseSettings(), {
      dryRun: false,
      tombstoneSyncIds: tombstones
    });
    assert.equal(stats.errors.length, 0, `security test errors: ${stats.errors.join("; ")}`);
    assert.equal(stats.added, 1);

    const props = await logseqApi.Editor.getAllProperties();
    const sidIdent = props.find((p) => p.title === "reading-sync-id").ident;
    const rows = logseqApi.queryRaw(
      `[:find (pull ?b [:db/id :block/title]) :where [?b :${sidIdent} "${syncId}"]]`
    );
    assert.equal(rows.length, 1);
    const title = String(rows[0][0]["block/title"] || "");
    assert.ok(!title.includes("{{embed"), `raw {{embed should be neutralized: ${title}`);
    assert.ok(!title.includes("{{query"), `raw {{query should be neutralized: ${title}`);
    assert.ok(!/\]\(\s*javascript:/i.test(title), `javascript: link should be neutralized: ${title}`);
  });
});
