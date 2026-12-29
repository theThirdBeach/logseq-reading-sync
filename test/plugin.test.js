import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createRuntime,
  SETTINGS_SCHEMA,
  buildSettingsSchema,
  computeAutoSyncNotice,
  filterFolderFiles,
  AUTO_DETECT_ORDER,
  TOMBSTONES_KEY_PREFIX,
  MAX_TOMBSTONES,
  STARTER_QUERIES
} from "../index.js";
import registry from "../src/adapters/registry.js";
import engine from "../src/sync-engine.js";
import ui from "../src/ui.js";
import model from "../src/model.js";
import authStoreModule from "../src/auth-store.js";
import grimmoryAdapter from "../src/adapters/grimmory.js";
import "../src/adapters/readwise.js";
import "../src/adapters/kavita.js";
import "../src/adapters/wallabag.js";
import "../src/adapters/karakeep.js";
import "../src/adapters/webdav.js";
import "../src/adapters/kindle.js";
import "../src/adapters/koreader.js";
import "../src/adapters/kobo.js";
import "../src/adapters/readest.js";
import "../src/adapters/moonreader.js";
import "../src/adapters/libby.js";
import "../src/adapters/readwise-csv.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function createMemoryAuthStore() {
  const map = new Map();
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k)
  };
  return { store: authStoreModule.createAuthStore({ storage }), map };
}

function withMockLocalStorage(storeMap) {
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const mock = {
    getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
    setItem: (k, v) => storeMap.set(k, String(v)),
    removeItem: (k) => storeMap.delete(k)
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: mock,
    configurable: true,
    writable: true
  });
  return () => {
    if (prevDesc) {
      Object.defineProperty(globalThis, "localStorage", prevDesc);
    } else {
      delete globalThis.localStorage;
    }
  };
}

const ROOT = path.resolve(__dirname, "..");

function walkJsFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkJsFiles(full));
    } else if (entry.name.endsWith(".js")) {
      out.push(full);
    }
  }
  return out;
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createIsolatedRegistry(adapters) {
  const map = new Map();
  for (const a of adapters) map.set(a.id, a);
  return {
    registerAdapter(a) {
      map.set(a.id, a);
      return a;
    },
    getAdapter(id) {
      return map.get(id) || null;
    },
    listAdapters() {
      return Array.from(map.values());
    },
    getRemoteAdapters() {
      return Array.from(map.values()).filter((a) => a.kind === "remote");
    },
    getFileAdapters() {
      return Array.from(map.values()).filter((a) => a.kind === "file");
    },
    clearAdapters() {
      map.clear();
    }
  };
}

function createBaseMockLogseq(settingsOverrides = {}, extra = {}) {
  const messages = [];
  const pages = new Map();
  const blocks = new Map();
  const writeOps = [];
  let nextId = 1;
  let graphChangedHandler = null;
  let settingsChangedHandler = null;
  let currentGraphName = extra.graphName || "Demo";

  const mockLogseq = {
    settings: {
      grimmoryEnabled: true,
      grimmoryUrl: "https://books.example.com",
      grimmoryUsername: "reader",
      grimmoryPassword: "secret",
      syncSectionHeading: "Synced Highlights",
      entryLayout: "note-first",
      autoSyncOnStartup: false,
      autoSyncIntervalMinutes: 0,
      ...settingsOverrides
    },
    App: {
      checkCurrentIsDbGraph: async () => false,
      getCurrentGraph: async () => ({ name: currentGraphName }),
      registerUIItem() {},
      registerCommandPalette() {},
      onThemeModeChanged() {},
      getUserConfigs: async () => ({ preferredThemeMode: "dark" }),
      onCurrentGraphChanged(fn) {
        graphChangedHandler = fn;
        return () => {};
      }
    },
    UI: {
      async showMsg(msg, type) {
        messages.push({ msg, type });
      }
    },
    Editor: {
      getAllPages: async () => Array.from(pages.values()),
      getPage: async (name) => pages.get(String(name).toLowerCase()) || null,
      createPage: async (name, props) => {
        writeOps.push({ op: "createPage", name });
        const p = {
          id: nextId++,
          uuid: `p-${nextId}`,
          name: name.toLowerCase(),
          title: name,
          properties: props || {}
        };
        pages.set(p.name, p);
        return p;
      },
      getPageProperties: async () => ({}),
      upsertBlockProperty: async () => {
        writeOps.push({ op: "upsertBlockProperty" });
      },
      getPageBlocksTree: async (uuid) => Array.from(blocks.values()).filter((b) => b.parentUuid === uuid),
      appendBlockInPage: async (uuid, content) => {
        writeOps.push({ op: "appendBlockInPage", content });
        const b = { id: nextId++, uuid: `b-${nextId}`, parentUuid: uuid, content, title: content, children: [] };
        blocks.set(b.uuid, b);
        return b;
      },
      insertBlock: async (targetUuid, content) => {
        writeOps.push({ op: "insertBlock", content });
        const b = { id: nextId++, uuid: `b-${nextId}`, parentUuid: targetUuid, content, title: content, children: [] };
        blocks.set(b.uuid, b);
        return b;
      }
    },
    provideStyle() {},
    setMainUIInlineStyle() {},
    showMainUI() {},
    hideMainUI() {},
    toggleMainUI() {},
    provideModel(modelObj) {
      if (extra.onProvideModel) extra.onProvideModel(modelObj);
    },
    useSettingsSchema() {},
    updateSettings(patch) {
      setTimeout(() => {
        mockLogseq.settings = { ...mockLogseq.settings, ...patch };
        if (settingsChangedHandler) settingsChangedHandler();
      }, 10);
    },
    onSettingsChanged(fn) {
      settingsChangedHandler = fn;
      return () => {};
    },
    beforeunload() {}
  };

  return {
    mockLogseq,
    messages,
    pages,
    blocks,
    writeOps,
    setGraphName(name) {
      currentGraphName = name;
    },
    triggerGraphChanged() {
      if (graphChangedHandler) graphChangedHandler();
    },
    triggerSettingsChanged() {
      if (settingsChangedHandler) settingsChangedHandler();
    }
  };
}

test("static check: zero destructive deletion API calls in index.js, src/, and scripts/", () => {
  const files = [
    path.join(ROOT, "index.js"),
    ...walkJsFiles(path.join(ROOT, "src")),
    ...walkJsFiles(path.join(ROOT, "scripts"))
  ];
  assert.ok(files.length >= 9);
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    assert.equal(
      /removeBlock|deletePage|deleteRecycledPagePermanently/.test(src),
      false,
      `Forbidden deletion API reference in ${f}`
    );
  }
});

test("static check: no personal URL leak in index.js, src/, README.md, or CONTRIBUTING.md", () => {
  const files = [
    path.join(ROOT, "index.js"),
    ...walkJsFiles(path.join(ROOT, "src")),
    path.join(ROOT, "README.md"),
    path.join(ROOT, "CONTRIBUTING.md")
  ];
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    assert.equal(src.includes("tail22d5cb.ts.net"), false, `Personal URL leak found in ${f}`);
  }
});

test("SETTINGS_SCHEMA exposes exactly 5 consolidated sections with ZERO secret fields", () => {
  const fullSchema = buildSettingsSchema(registry);
  const byKey = new Map(fullSchema.map((s) => [s.key, s]));
  const headings = fullSchema.filter((s) => s.type === "heading").map((s) => s.title);
  assert.deepEqual(headings, [
    "Library Server Sync (Automatic)",
    "Offline File Imports (No Server Needed)",
    "Automatic Sync & Safety (Library Servers Only)",
    "Note Layout & Organization",
    "Logseq Property Mapping (Optional / Advanced)"
  ]);

  // Safety invariant: ZERO password/token/apiKey/clientSecret fields in SETTINGS_SCHEMA or fullSchema!
  for (const item of [...SETTINGS_SCHEMA, ...fullSchema]) {
    assert.equal(
      /password|token|apikey|api_key|clientsecret|client_secret|secret/i.test(item.key),
      false,
      `Forbidden secret field in SETTINGS_SCHEMA: ${item.key}`
    );
  }

  // Offline file import bookmark toggles use concise consolidated labels
  assert.equal(byKey.get("kindleIncludeBookmarks").title, "Include bookmarks: Kindle");
  assert.equal(byKey.get("koreaderIncludeBookmarks").title, "Include bookmarks: KOReader");
  assert.equal(byKey.get("koboIncludeBookmarks").title, "Include bookmarks: Kobo");
  assert.equal(byKey.get("readestIncludeBookmarks").title, "Include bookmarks: Readest");
  assert.equal(byKey.get("moonreaderIncludeBookmarks").title, "Include bookmarks: Moon+ Reader");
  assert.equal(byKey.get("libbyIncludeBookmarks").title, "Include bookmarks: Libby");
  assert.equal(byKey.has("readwiseCsvHeading"), false);

  for (const expected of [
    "grimmoryUrl",
    "grimmoryIncludeBookNotes",
    "kavitaUrl",
    "wallabagUrl",
    "karakeepUrl",
    "webdavUrl",
    "readwiseEnabled",
    "syncSectionHeading",
    "entryLayout",
    "quoteStyle",
    "includeSourceLink",
    "groupByChapter",
    "processedProperty",
    "createMissingMetadataProperties",
    "bookTag",
    "authorProperty",
    "isbnProperty",
    "quoteTag",
    "locationProperty",
    "sourceProperty",
    "targetGraph",
    "allowInsecureHttp",
    "bookPageTitleTemplate",
    "pageTitleCollisionPolicy",
    "collisionSuffix",
    "autoSyncIntervalMinutes"
  ]) {
    assert.ok(byKey.has(expected), `Missing setting key: ${expected}`);
  }
  assert.equal(byKey.get("includeSourceLink").type, "boolean");
  assert.equal(byKey.get("includeSourceLink").default, false);
  assert.equal(byKey.get("isbnProperty").type, "string");
  assert.equal(byKey.get("isbnProperty").default, "");
  assert.equal(byKey.get("quoteTag").default, "Quote");
  assert.equal(byKey.get("locationProperty").default, "Location");
  assert.equal(byKey.get("sourceProperty").default, "Source");
  assert.equal(byKey.get("autoSyncIntervalMinutes").default, 0);
  assert.equal(byKey.get("allowInsecureHttp").type, "boolean");
  assert.equal(byKey.get("allowInsecureHttp").default, false);
  assert.match(byKey.get("allowInsecureHttp").description, /unencrypted/i);
  assert.match(byKey.get("allowInsecureHttp").description, /outside this computer/i);
  assert.match(byKey.get("allowInsecureHttp").description, /home Wi-Fi/i);
  assert.equal(byKey.get("bookPageTitleTemplate").default, "{{title}}");
  assert.equal(byKey.get("pageTitleCollisionPolicy").default, "disambiguate");
  assert.deepEqual(byKey.get("pageTitleCollisionPolicy").enumChoices, [
    "disambiguate",
    "attach",
    "namespace"
  ]);
  assert.equal(byKey.get("collisionSuffix").default, "Book");
  assert.equal(byKey.get("collisionSuffix").title, "Extra label for duplicate book names");
  assert.match(byKey.get("collisionSuffix").description, /same name as an existing note page/i);
  assert.match(byKey.get("propertyMappingHeading").description, /Most users don't need to change these/i);
  assert.match(byKey.get("autoSyncSafetyHeading").description, /Library Servers/i);
});

test("concurrent overlapping runRemoteSync calls skip the second invocation", async () => {
  const deferred = createDeferred();
  let fetchCalls = 0;

  const fakeRemote = {
    id: "fake-remote",
    name: "FakeRemote",
    kind: "remote",
    isConfigured: () => true,
    async fetch() {
      fetchCalls++;
      return deferred.promise;
    }
  };

  const env = createBaseMockLogseq();
  const runtime = createRuntime({
    logseq: env.mockLogseq,
    registry: createIsolatedRegistry([fakeRemote]),
    engine,
    ui
  });
  runtime.start();

  const first = runtime.runRemoteSync({ silent: false });
  const second = await runtime.runRemoteSync({ silent: false });

  assert.equal(second, null);
  assert.equal(fetchCalls, 1);
  assert.ok(env.messages.some((m) => /already running/i.test(m.msg)));

  deferred.resolve([
    {
      book: model.normalizeBook({ sourceId: "fake-remote", externalBookId: "fake:1", title: "Overlap Book" }),
      entries: [model.normalizeEntry({ sourceId: "fake-remote", syncId: "fake:H:1", text: "Once only." })]
    }
  ]);

  const firstRes = await first;
  assert.equal(firstRes.added, 1);
  assert.equal(fetchCalls, 1);
  runtime.clearTimers();
});

test("onCurrentGraphChanged mid-sync aborts and performs zero writes to the new graph", async () => {
  const deferred = createDeferred();
  let receivedSignal = null;

  const fakeRemote = {
    id: "slow-remote",
    name: "SlowRemote",
    kind: "remote",
    isConfigured: () => true,
    async fetch(ctx) {
      receivedSignal = ctx.signal;
      return deferred.promise;
    }
  };

  const env = createBaseMockLogseq({}, { graphName: "GraphA" });
  const runtime = createRuntime({
    logseq: env.mockLogseq,
    registry: createIsolatedRegistry([fakeRemote]),
    engine,
    ui
  });
  runtime.start();

  const syncPromise = runtime.runRemoteSync({ silent: false });
  // Trigger graph switch while fetch() is still pending
  env.setGraphName("GraphB");
  env.triggerGraphChanged();
  assert.equal(receivedSignal.aborted, true);

  deferred.resolve([
    {
      book: model.normalizeBook({ sourceId: "slow-remote", externalBookId: "slow:1", title: "Wrong Graph Book" }),
      entries: [model.normalizeEntry({ sourceId: "slow-remote", syncId: "slow:H:1", text: "Must not write!" })]
    }
  ]);

  const res = await syncPromise;
  assert.equal(res.aborted, true);
  assert.equal(env.writeOps.length, 0);
  assert.equal(env.pages.size, 0);
  runtime.clearTimers();
});

test("targetGraph guard skips auto-sync when wrong graph is open", async () => {
  let fetched = false;
  const fakeRemote = {
    id: "guarded-remote",
    name: "GuardedRemote",
    kind: "remote",
    isConfigured: () => true,
    async fetch() {
      fetched = true;
      return [];
    }
  };

  const env = createBaseMockLogseq({ targetGraph: "ReadingVault" }, { graphName: "WorkNotes" });
  const runtime = createRuntime({
    logseq: env.mockLogseq,
    registry: createIsolatedRegistry([fakeRemote]),
    engine,
    ui
  });
  runtime.start();

  assert.equal(await runtime.checkTargetGraphGuard(true), false);
  const autoRes = await runtime.runRemoteSync({ silent: true });
  assert.equal(autoRes, null);
  assert.equal(fetched, false);

  // Manual sync still works on any graph
  await runtime.runRemoteSync({ silent: false });
  assert.equal(fetched, true);

  // Auto-sync runs when matching graph (case-insensitive) is open
  fetched = false;
  env.setGraphName("readingvault");
  assert.equal(await runtime.checkTargetGraphGuard(true), true);
  await runtime.runRemoteSync({ silent: true });
  assert.equal(fetched, true);
  runtime.clearTimers();
});

test("onSettingsChanged preserves pending startupTimer and invokes adapter.onSettingsChanged", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

  let settingsNotified = 0;
  let fetchCalls = 0;
  const fakeRemote = {
    id: "timer-remote",
    name: "TimerRemote",
    kind: "remote",
    isConfigured: () => true,
    onSettingsChanged() {
      settingsNotified++;
    },
    async fetch() {
      fetchCalls++;
      return [];
    }
  };

  const env = createBaseMockLogseq({ autoSyncOnStartup: true, autoSyncIntervalMinutes: 0 });
  const runtime = createRuntime({
    logseq: env.mockLogseq,
    registry: createIsolatedRegistry([fakeRemote]),
    engine,
    ui
  });
  runtime.start();

  // Trigger settings change BEFORE startupTimer fires (8-15s)
  env.triggerSettingsChanged();
  t.mock.timers.tick(600);
  await Promise.resolve();
  assert.equal(settingsNotified, 1);

  // Advance past max startup jitter (15s) — startupTimer must still fire!
  t.mock.timers.tick(16000);
  await new Promise((r) => setImmediate(r));
  assert.equal(fetchCalls, 1);
  runtime.clearTimers();
});

test("dynamic multi-adapter support runs both remote adapters in runRemoteSync and testRemoteConnection", async () => {
  const remoteA = {
    id: "remote-a",
    name: "AlphaReader",
    kind: "remote",
    isConfigured: () => true,
    async testConnection() {
      return { ok: true, bookCount: 1, entryCount: 2 };
    },
    async fetch() {
      return [
        {
          book: model.normalizeBook({ sourceId: "remote-a", externalBookId: "a:1", title: "Alpha Book" }),
          entries: [model.normalizeEntry({ sourceId: "remote-a", syncId: "a:H:1", text: "From Alpha" })]
        }
      ];
    }
  };

  const remoteB = {
    id: "remote-b",
    name: "BetaReader",
    kind: "remote",
    isConfigured: () => true,
    async testConnection() {
      return { ok: true, bookCount: 2, entryCount: 5 };
    },
    async fetch() {
      return [
        {
          book: model.normalizeBook({ sourceId: "remote-b", externalBookId: "b:1", title: "Beta Book" }),
          entries: [model.normalizeEntry({ sourceId: "remote-b", syncId: "b:H:1", text: "From Beta" })]
        }
      ];
    }
  };

  const env = createBaseMockLogseq();
  const runtime = createRuntime({
    logseq: env.mockLogseq,
    registry: createIsolatedRegistry([remoteA, remoteB]),
    engine,
    ui
  });
  runtime.start();

  const testRes = await runtime.testRemoteConnection();
  assert.equal(testRes.length, 2);
  assert.deepEqual(
    testRes.map((r) => r.id),
    ["remote-a", "remote-b"]
  );
  assert.equal(testRes[0].entryCount, 2);
  assert.equal(testRes[1].entryCount, 5);

  const syncRes = await runtime.runRemoteSync({ silent: false });
  assert.equal(syncRes.booksProcessed, 2);
  assert.equal(syncRes.added, 2);
  assert.ok(env.pages.has("alpha book"));
  assert.ok(env.pages.has("beta book"));
  runtime.clearTimers();
});

test("Libby multi-file import imports multiple files cleanly in one batch", async () => {
  const env = createBaseMockLogseq({ grimmoryEnabled: false });
  const runtime = createRuntime({ logseq: env.mockLogseq, registry, engine, ui });
  runtime.start();

  const file1Text = JSON.stringify({
    title: { text: "The Hobbit", titleId: "h-1" },
    highlights: [{ chapter: "Ch 1", quote: "In a hole in the ground there lived a hobbit." }]
  });
  const file2Text = JSON.stringify({
    title: { text: "Dune", titleId: "d-1" },
    highlights: [{ chapter: "Book I", quote: "I must not fear." }]
  });

  const stats = await runtime.importFilesWithAdapter("libby", [
    { name: "hobbit.json", size: file1Text.length, text: async () => file1Text },
    { name: "dune.json", size: file2Text.length, text: async () => file2Text }
  ]);

  assert.equal(stats.booksProcessed, 2);
  assert.equal(stats.added, 2);
  assert.equal(stats.errors.length, 0);
  assert.ok(env.pages.has("the hobbit"));
  assert.ok(env.pages.has("dune"));
  runtime.clearTimers();
});

test("empty-server feedback reports 0 highlights/notes with Readest Reading Sync guidance", async () => {
  grimmoryAdapter.clearTokenCache();
  const env = createBaseMockLogseq();

  const emptyFetch = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({ accessToken: "tok", refreshToken: "ref", expires: 3600 });
        }
      };
    }
    if (url.includes("/api/v1/notebook?page=0&size=1")) {
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({ content: [], totalElements: 0 });
        }
      };
    }
    if (url.endsWith("/api/v1/notebook/books")) {
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify([]);
        }
      };
    }
    if (url.includes("/api/v1/notebook/export")) {
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify([]);
        }
      };
    }
    return { ok: false, status: 404, async text() { return "{}"; } };
  };

  const runtime = createRuntime({
    logseq: env.mockLogseq,
    registry,
    engine,
    ui,
    fetchFn: emptyFetch
  });
  runtime.start();

  const testRes = await runtime.testRemoteConnection();
  assert.equal(testRes[0].ok, true);
  assert.equal(testRes[0].entryCount, 0);
  assert.ok(env.messages.some((m) => /0 highlights\/notes/.test(m.msg)));

  const syncRes = await runtime.runRemoteSync({ silent: false });
  assert.equal(syncRes.fetchedEntries, 0);
  assert.ok(env.messages.some((m) => /Reading Sync.*Grimmory.*OPDS/i.test(m.msg)));
  runtime.clearTimers();
});

function createMockDocument() {
  const root = { innerHTML: "" };
  const styleEl = { id: "", textContent: "" };
  const listeners = new Map();
  const doc = {
    activeElement: null,
    head: { appendChild() {} },
    documentElement: { setAttribute() {} },
    getElementById(id) {
      if (id === "lrs-root") return root;
      if (id === "lrs-iframe-styles") return styleEl;
      return null;
    },
    querySelectorAll() {
      return [];
    },
    createElement() {
      return { id: "", textContent: "" };
    },
    addEventListener(ev, fn) {
      listeners.set(ev, fn);
    },
    removeEventListener(ev) {
      listeners.delete(ev);
    }
  };
  return { doc, root };
}

test("saveQuickSetup rejects embedded-credential and non-http URLs without persisting", async () => {
  const { doc, root } = createMockDocument();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const updateCalls = [];
    const env = createBaseMockLogseq({
      grimmoryUrl: "https://original.example.com",
      grimmoryUsername: "orig",
      grimmoryPassword: "pw"
    });
    env.mockLogseq.updateSettings = async (patch) => {
      updateCalls.push(patch);
      env.mockLogseq.settings = { ...env.mockLogseq.settings, ...patch };
    };

    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([grimmoryAdapter]),
      engine,
      ui
    });
    runtime.start();

    const embeddedRes = await runtime.saveQuickSetup({
      url: "https://user:pass@books.example.com",
      username: "reader",
      password: "secret"
    });
    assert.equal(embeddedRes, null);
    assert.equal(updateCalls.length, 0);
    assert.equal(env.mockLogseq.settings.grimmoryUrl, "https://original.example.com");
    assert.ok(
      root.innerHTML.includes(
        "Server URL cannot include embedded username or password."
      )
    );

    const ftpRes = await runtime.saveQuickSetup({
      url: "ftp://books.example.com",
      username: "reader",
      password: "secret"
    });
    assert.equal(ftpRes, null);
    assert.equal(updateCalls.length, 0);
    assert.ok(root.innerHTML.includes("Server URL must start with http:// or https://"));
    runtime.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("saveQuickSetup checks grimmory result specifically and avoids clearing fresh token cache", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { doc, root } = createMockDocument();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    let grimmorySettingsCleared = 0;
    let grimmoryShouldPass = false;

    const fakeOther = {
      id: "other",
      name: "Other",
      kind: "remote",
      isConfigured: () => true,
      async testConnection() {
        return { ok: true, bookCount: 1, entryCount: 1 };
      }
    };
    const fakeGrimmory = {
      id: "grimmory",
      name: "Grimmory",
      kind: "remote",
      authType: "login-refresh",
      isConfigured: (s, session) => Boolean(s.grimmoryUrl && session && session.accessToken),
      onSettingsChanged() {
        grimmorySettingsCleared++;
      },
      async signIn({ url, username, password }) {
        if (grimmoryShouldPass) {
          return {
            ok: true,
            session: { baseUrl: url, username, accessToken: "acc-ok", refreshToken: "ref-ok" }
          };
        }
        return { ok: false, error: "Invalid Grimmory credentials" };
      },
      async testConnection() {
        return grimmoryShouldPass
          ? { ok: true, bookCount: 2, entryCount: 4 }
          : { ok: false, error: "Invalid Grimmory credentials" };
      }
    };

    const { store: authStore } = createMemoryAuthStore();
    const updateCalls = [];
    const env = createBaseMockLogseq({
      grimmoryUrl: "",
      grimmoryUsername: "",
      grimmoryPassword: ""
    });
    const origUpdate = env.mockLogseq.updateSettings;
    env.mockLogseq.updateSettings = (patch) => {
      updateCalls.push(patch);
      return origUpdate(patch);
    };

    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([fakeOther, fakeGrimmory]),
      engine,
      ui,
      authStore
    });
    runtime.start();

    // Fail case: "other" succeeds, "grimmory" fails -> must NOT persist, drawer stays open, no duplicate errors/toast
    const failRes = await runtime.saveQuickSetup({
      url: "books.example.com/",
      username: "reader",
      password: "wrong"
    });
    assert.ok(Array.isArray(failRes));
    assert.equal(updateCalls.length, 0);
    assert.equal(env.mockLogseq.settings.grimmoryUrl, "");
    assert.equal(authStore.getSession("grimmory"), null);
    assert.ok(root.innerHTML.includes("Invalid Grimmory credentials"));
    assert.equal(root.innerHTML.includes('id="lrs-errors"'), false);
    assert.equal(env.messages.length, 0);
    // Only cleared once BEFORE signIn
    assert.equal(grimmorySettingsCleared, 1);
    t.mock.timers.tick(600);
    await Promise.resolve();
    assert.equal(grimmorySettingsCleared, 1);

    // Success case: grimmory succeeds -> saves session in authStore, ONLY non-secret settings via updateSettings
    grimmoryShouldPass = true;
    await runtime.saveQuickSetup({
      url: "https://books.example.com",
      username: "reader",
      password: "right"
    });
    assert.equal(updateCalls.length, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(updateCalls[0], "grimmoryPassword"), false);
    assert.equal(authStore.getSession("grimmory").accessToken, "acc-ok");
    assert.equal(authStore.getSession("grimmory").password, undefined);
    assert.equal(root.innerHTML.includes('id="lrs-setup-drawer"'), false);
    assert.equal(runtime.getSettings().grimmoryUrl, "https://books.example.com");
    assert.equal(env.mockLogseq.settings.grimmoryUrl, ""); // async IPC hasn't landed yet
    assert.equal(grimmorySettingsCleared, 2);

    // Advance past async IPC round-trip (10ms) and debounce (500ms)
    t.mock.timers.tick(600);
    await Promise.resolve();
    assert.equal(env.mockLogseq.settings.grimmoryUrl, "https://books.example.com");
    assert.equal(env.mockLogseq.settings.grimmoryPassword, "");
    assert.equal(grimmorySettingsCleared, 2);
    runtime.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("saveQuickSetup handles concurrent syncInProgress without claiming bad credentials", async () => {
  const { doc, root } = createMockDocument();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const deferred = createDeferred();
    const updateCalls = [];
    const fakeRemote = {
      id: "grimmory",
      name: "Grimmory",
      kind: "remote",
      isConfigured: () => true,
      async fetch() {
        return deferred.promise;
      }
    };
    const env = createBaseMockLogseq();
    env.mockLogseq.updateSettings = async (patch) => {
      updateCalls.push(patch);
    };

    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([fakeRemote]),
      engine,
      ui
    });
    runtime.start();

    const syncPromise = runtime.runRemoteSync({ silent: false });
    const setupRes = await runtime.saveQuickSetup({
      url: "https://books.example.com",
      username: "reader",
      password: "secret"
    });
    assert.equal(setupRes, null);
    assert.equal(updateCalls.length, 0);
    assert.ok(root.innerHTML.includes("already running"));
    assert.equal(root.innerHTML.includes("Check your server address, username, and password."), false);

    deferred.resolve([]);
    await syncPromise;
    runtime.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("saveQuickSetup reports missing Grimmory connection module when adapter is absent", async () => {
  const { doc, root } = createMockDocument();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const updateCalls = [];
    const env = createBaseMockLogseq({ grimmoryUrl: "", grimmoryUsername: "", grimmoryPassword: "" });
    env.mockLogseq.updateSettings = async (patch) => {
      updateCalls.push(patch);
    };

    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([]),
      engine,
      ui
    });
    runtime.start();

    const setupRes = await runtime.saveQuickSetup({
      url: "https://books.example.com",
      username: "reader",
      password: "secret"
    });
    assert.equal(setupRes, null);
    assert.equal(updateCalls.length, 0);
    assert.ok(root.innerHTML.includes("Could not find the Grimmory connection module. Try reloading the plugin."));
    assert.equal(root.innerHTML.includes("already running"), false);
    runtime.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("saveQuickSetup uses plain-English fallback error when connection fails without error detail", async () => {
  const { doc, root } = createMockDocument();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const fakeGrimmory = {
      id: "grimmory",
      name: "Grimmory",
      kind: "remote",
      isConfigured: (s, session) => Boolean(s.grimmoryUrl && session && session.accessToken),
      async signIn() {
        return { ok: false };
      },
      async testConnection() {
        return { ok: false };
      }
    };
    const { store: authStore } = createMemoryAuthStore();
    const env = createBaseMockLogseq({ grimmoryUrl: "", grimmoryUsername: "", grimmoryPassword: "" });
    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([fakeGrimmory]),
      engine,
      ui,
      authStore
    });
    runtime.start();

    const setupRes = await runtime.saveQuickSetup({
      url: "https://books.example.com",
      username: "reader",
      password: "wrong"
    });
    assert.ok(Array.isArray(setupRes));
    assert.ok(root.innerHTML.includes("Check your server address, username, and password."));
    runtime.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("runRemoteSync dryRun on fetch error does NOT render preview card and sets error status", async () => {
  const { doc, root } = createMockDocument();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const failingRemote = {
      id: "grimmory",
      name: "Grimmory",
      kind: "remote",
      isConfigured: () => true,
      async fetch() {
        throw new Error("Server unreachable");
      }
    };

    const env = createBaseMockLogseq();
    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([failingRemote]),
      engine,
      ui
    });
    runtime.start();

    const res = await runtime.runRemoteSync({ silent: false, dryRun: true });
    assert.equal(res.errors.length, 1);
    assert.equal(root.innerHTML.includes('id="lrs-preview-card"'), false);
    assert.ok(root.innerHTML.includes('data-level="error"'));
    assert.ok(root.innerHTML.includes("Server unreachable"));
    assert.ok(env.messages.some((m) => m.type === "error" && /Server unreachable/.test(m.msg)));
    runtime.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("runRemoteSync dryRun on empty server shows Readest hint and omits misleading Markdown badge", async () => {
  const { doc, root } = createMockDocument();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const emptyRemote = {
      id: "grimmory",
      name: "Grimmory",
      kind: "remote",
      emptyHint:
        "In Readest, turn on Reading Sync (Settings → Integrations → Reading Sync → Grimmory) — OPDS alone only downloads books.",
      isConfigured: () => true,
      async fetch() {
        return [];
      }
    };

    // Case 1: checkCurrentIsDbGraph unavailable -> schemaReport null -> no "Markdown graph" badge
    const envUnknown = createBaseMockLogseq();
    delete envUnknown.mockLogseq.App.checkCurrentIsDbGraph;
    const runtimeUnknown = createRuntime({
      logseq: envUnknown.mockLogseq,
      registry: createIsolatedRegistry([emptyRemote]),
      engine,
      ui
    });
    runtimeUnknown.start();

    const resUnknown = await runtimeUnknown.runRemoteSync({ silent: false, dryRun: true });
    assert.equal(resUnknown.fetchedEntries, 0);
    assert.equal(resUnknown.schemaReport, null);
    assert.ok(root.innerHTML.includes('id="lrs-preview-card"'));
    assert.ok(root.innerHTML.includes("OPDS alone only downloads books"));
    assert.equal(root.innerHTML.includes("Markdown graph"), false);
    runtimeUnknown.clearTimers();

    // Case 2: DB graph -> schemaReport.isDbGraph === true -> no "Markdown graph" badge
    const envDb = createBaseMockLogseq();
    envDb.mockLogseq.App.checkCurrentIsDbGraph = async () => true;
    const runtimeDb = createRuntime({
      logseq: envDb.mockLogseq,
      registry: createIsolatedRegistry([emptyRemote]),
      engine,
      ui
    });
    runtimeDb.start();

    const resDb = await runtimeDb.runRemoteSync({ silent: false, dryRun: true });
    assert.equal(resDb.fetchedEntries, 0);
    assert.equal(resDb.schemaReport.isDbGraph, true);
    assert.ok(root.innerHTML.includes("OPDS alone only downloads books"));
    assert.equal(root.innerHTML.includes("Markdown graph"), false);
    runtimeDb.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("runRemoteSync passes warning severity to notify when warnings are present", async () => {
  const remote = {
    id: "grimmory",
    name: "Grimmory",
    kind: "remote",
    isConfigured: () => true,
    getSecurityWarnings: grimmoryAdapter.getSecurityWarnings,
    async fetch() {
      return [
        {
          book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "g:1", title: "Warn Book" }),
          entries: [model.normalizeEntry({ sourceId: "grimmory", syncId: "g:H:1", text: "Note" })]
        }
      ];
    }
  };

  const env = createBaseMockLogseq({ grimmoryUrl: "http://books.example.com" });
  const runtime = createRuntime({
    logseq: env.mockLogseq,
    registry: createIsolatedRegistry([remote]),
    engine,
    ui
  });
  runtime.start();

  const dryRes = await runtime.runRemoteSync({ silent: false, dryRun: true });
  assert.ok(dryRes.warnings.length > 0);
  assert.equal(env.messages[env.messages.length - 1].type, "warning");

  const syncRes = await runtime.runRemoteSync({ silent: false, dryRun: false });
  assert.ok(syncRes.warnings.length > 0);
  assert.equal(env.messages[env.messages.length - 1].type, "warning");
  runtime.clearTimers();
});

test("first-time saveQuickSetup succeeds immediately with async void updateSettings and immediate runRemoteSync sees new creds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { doc, root } = createMockDocument();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    let fetchSeenCreds = null;
    const fakeGrimmory = {
      id: "grimmory",
      name: "Grimmory",
      kind: "remote",
      authType: "login-refresh",
      isConfigured: (s, session) => Boolean(s.grimmoryUrl && session && session.accessToken),
      async signIn({ url, username, password }) {
        return password === "first-pass"
          ? { ok: true, session: { baseUrl: url, username, accessToken: "tok-first", refreshToken: "ref-first" } }
          : { ok: false, error: "Bad password" };
      },
      async fetch({ settings, session }) {
        fetchSeenCreds = {
          url: settings.grimmoryUrl,
          username: settings.grimmoryUsername,
          token: session && session.accessToken,
          passwordInSettings: settings.grimmoryPassword
        };
        return [
          {
            book: model.normalizeBook({ sourceId: "grimmory", externalBookId: "g:1", title: "Immediate Book" }),
            entries: [model.normalizeEntry({ sourceId: "grimmory", syncId: "g:H:1", text: "Works immediately" })]
          }
        ];
      }
    };

    const { store: authStore } = createMemoryAuthStore();
    const env = createBaseMockLogseq({
      grimmoryUrl: "",
      grimmoryUsername: "",
      grimmoryPassword: ""
    });
    const updateReturns = [];
    const origUpdate = env.mockLogseq.updateSettings;
    env.mockLogseq.updateSettings = (patch) => {
      const ret = origUpdate(patch);
      updateReturns.push(ret);
      return ret;
    };

    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([fakeGrimmory]),
      engine,
      ui,
      authStore
    });
    runtime.start();

    const setupRes = await runtime.saveQuickSetup({
      url: "https://books.example.com",
      username: "new-user",
      password: "first-pass"
    });
    assert.equal(setupRes[0].ok, true);
    assert.equal(updateReturns.length, 1);
    assert.equal(updateReturns[0], undefined); // real @logseq/libs returns void
    assert.equal(root.innerHTML.includes('id="lrs-setup-drawer"'), false);

    // Before the 10ms async IPC finishes, mockLogseq.settings is still blank,
    // but runtime.getSettings() sees non-secret URL/username and authStore holds the session!
    assert.equal(env.mockLogseq.settings.grimmoryUrl, "");
    assert.equal(runtime.getSettings().grimmoryUrl, "https://books.example.com");
    assert.equal(runtime.getSettings().grimmoryUsername, "new-user");
    assert.equal(runtime.getSettings().grimmoryPassword, "");

    const syncRes = await runtime.runRemoteSync({ silent: false });
    assert.equal(syncRes.added, 1);
    assert.deepEqual(fetchSeenCreds, {
      url: "https://books.example.com",
      username: "new-user",
      token: "tok-first",
      passwordInSettings: ""
    });

    // After async IPC fires, mockLogseq.settings catches up and password stays empty
    t.mock.timers.tick(600);
    await Promise.resolve();
    assert.equal(env.mockLogseq.settings.grimmoryUrl, "https://books.example.com");
    assert.equal(env.mockLogseq.settings.grimmoryPassword, "");
    runtime.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("saveQuickSetup Update Login tests NEW credentials (not old) and preserves old settings on failure", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { doc, root } = createMockDocument();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const testedCreds = [];
    let cachedToken = "old-token";

    const fakeGrimmory = {
      id: "grimmory",
      name: "Grimmory",
      kind: "remote",
      authType: "login-refresh",
      isConfigured: (s, session) => Boolean(s.grimmoryUrl && session && session.accessToken),
      onSettingsChanged() {
        cachedToken = null;
      },
      async signIn({ url, username, password }) {
        testedCreds.push({
          url,
          username,
          password,
          hadCachedToken: Boolean(cachedToken)
        });
        if (username === "new-user" && password === "new-good") {
          cachedToken = "new-token";
          return { ok: true, session: { baseUrl: url, username, accessToken: "new-token", refreshToken: "new-ref" } };
        }
        return { ok: false, error: "401 Unauthorized" };
      }
    };

    const { store: authStore } = createMemoryAuthStore();
    authStore.setSession("grimmory", { baseUrl: "https://old.example.com", username: "old-user", accessToken: "old-token", refreshToken: "old-ref" }, { persist: true });
    const env = createBaseMockLogseq({
      grimmoryUrl: "https://old.example.com",
      grimmoryUsername: "old-user",
      grimmoryPassword: ""
    });
    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([fakeGrimmory]),
      engine,
      ui,
      authStore
    });
    runtime.start();

    // Fail update login -> tests new creds with cleared token cache, keeps old creds & session, no toast or #lrs-errors
    await runtime.saveQuickSetup({
      url: "https://new.example.com",
      username: "new-user",
      password: "new-wrong"
    });
    assert.deepEqual(testedCreds[0], {
      url: "https://new.example.com",
      username: "new-user",
      password: "new-wrong",
      hadCachedToken: false
    });
    assert.equal(env.mockLogseq.settings.grimmoryUrl, "https://old.example.com");
    assert.equal(env.mockLogseq.settings.grimmoryUsername, "old-user");
    assert.equal(authStore.getSession("grimmory").accessToken, "old-token");
    assert.ok(root.innerHTML.includes("401 Unauthorized"));
    assert.equal(root.innerHTML.includes('id="lrs-errors"'), false);
    assert.equal(env.messages.length, 0);

    // Succeed update login -> persists new URL/username and rotates session in authStore
    await runtime.saveQuickSetup({
      url: "https://new.example.com",
      username: "new-user",
      password: "new-good"
    });
    t.mock.timers.tick(600);
    await Promise.resolve();
    assert.equal(env.mockLogseq.settings.grimmoryUrl, "https://new.example.com");
    assert.equal(env.mockLogseq.settings.grimmoryUsername, "new-user");
    assert.equal(env.mockLogseq.settings.grimmoryPassword, "");
    assert.equal(authStore.getSession("grimmory").accessToken, "new-token");
    runtime.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("saveQuickSetup blocks non-localhost http:// unless allowInsecureHttp is enabled", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { doc, root } = createMockDocument();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    let testCalls = 0;
    const fakeGrimmory = {
      id: "grimmory",
      name: "Grimmory",
      kind: "remote",
      authType: "login-refresh",
      isConfigured: (s, session) => Boolean(s.grimmoryUrl && session && session.accessToken),
      async signIn({ url, username }) {
        testCalls++;
        return { ok: true, session: { baseUrl: url, username, accessToken: "t", refreshToken: "r" } };
      }
    };

    const { store: authStore } = createMemoryAuthStore();
    const env = createBaseMockLogseq({
      grimmoryUrl: "",
      grimmoryUsername: "",
      grimmoryPassword: "",
      allowInsecureHttp: false
    });
    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([fakeGrimmory]),
      engine,
      ui,
      authStore
    });
    runtime.start();

    const blocked = await runtime.saveQuickSetup({
      url: "http://books.example.com",
      username: "reader",
      password: "secret"
    });
    assert.equal(blocked, null);
    assert.equal(testCalls, 0);
    assert.equal(env.mockLogseq.settings.grimmoryUrl, "");
    assert.ok(root.innerHTML.includes("https://"));
    assert.match(root.innerHTML, /Allow insecure HTTP connections/i);
    assert.match(root.innerHTML, /under Automatic Sync &amp; Safety \(Library Servers Only\) in Settings/i);

    // Allowed when allowInsecureHttp is true
    env.mockLogseq.settings.allowInsecureHttp = true;
    const allowed = await runtime.saveQuickSetup({
      url: "http://books.example.com",
      username: "reader",
      password: "secret"
    });
    assert.equal(allowed[0].ok, true);
    assert.equal(testCalls, 1);
    t.mock.timers.tick(600);
    await Promise.resolve();
    assert.equal(env.mockLogseq.settings.grimmoryUrl, "http://books.example.com");
    runtime.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("configureSchedule clamps autoSyncIntervalMinutes to [1, 10080] and disables at 0", (t) => {
  const capturedIntervals = [];
  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;
  let nextTimerId = 1;
  globalThis.setInterval = (fn, ms) => {
    const id = nextTimerId++;
    capturedIntervals.push({ id, ms });
    return id;
  };
  globalThis.clearInterval = () => {};
  try {
    const env = createBaseMockLogseq({ autoSyncIntervalMinutes: 0 });
    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([]),
      engine,
      ui
    });
    runtime.start();
    assert.equal(capturedIntervals.length, 0);

    // Very small positive value -> clamped up to 1 min (60000 ms)
    env.mockLogseq.settings.autoSyncIntervalMinutes = 0.001;
    runtime.configureSchedule();
    assert.equal(capturedIntervals.at(-1).ms, 60 * 1000);

    // Huge value that would overflow 32-bit setInterval -> clamped down to 10080 min (1 week)
    env.mockLogseq.settings.autoSyncIntervalMinutes = 999999;
    runtime.configureSchedule();
    assert.equal(capturedIntervals.at(-1).ms, 10080 * 60 * 1000);

    // 0 -> disables interval
    const countBefore = capturedIntervals.length;
    env.mockLogseq.settings.autoSyncIntervalMinutes = 0;
    runtime.configureSchedule();
    assert.equal(capturedIntervals.length, countBefore);

    runtime.clearTimers();
  } finally {
    globalThis.setInterval = origSetInterval;
    globalThis.clearInterval = origClearInterval;
  }
});

test("importFilesWithAdapter enforces 50 MB cumulative multi-file batch cap", async () => {
  const env = createBaseMockLogseq({ grimmoryEnabled: false });
  const runtime = createRuntime({ logseq: env.mockLogseq, registry, engine, ui });
  runtime.start();

  let readCalled = false;
  const mb = 1024 * 1024;
  const stats = await runtime.importFilesWithAdapter("libby", [
    { name: "part1.json", size: 20 * mb, text: async () => { readCalled = true; return "{}"; } },
    { name: "part2.json", size: 20 * mb, text: async () => { readCalled = true; return "{}"; } },
    { name: "part3.json", size: 15 * mb, text: async () => { readCalled = true; return "{}"; } }
  ]);

  assert.equal(readCalled, false);
  assert.equal(stats.booksProcessed, 0);
  assert.equal(stats.errors.length, 1);
  assert.match(stats.errors[0], /50 MB/i);
  assert.ok(env.messages.some((m) => m.type === "error" && /50 MB/i.test(m.msg)));
  runtime.clearTimers();
});

test("importFilesWithAdapter uses UTF-8 byte length for post-read 50 MB batch cap", async () => {
  const env = createBaseMockLogseq({ grimmoryEnabled: false });
  const runtime = createRuntime({ logseq: env.mockLogseq, registry, engine, ui });
  runtime.start();

  // Each emoji is 2 UTF-16 code units (.length) but 4 UTF-8 bytes:
  // 4.5M emojis = 9M .length (< 25M), 18 MB UTF-8 bytes (< 25 MB).
  // 3 files = 27M .length (< 50M), 54 MB UTF-8 bytes (> 50 MB).
  const chunk = "😀".repeat(4.5 * 1024 * 1024);
  const stats = await runtime.importFilesWithAdapter("libby", [
    { name: "utf8-1.json", size: 1, text: async () => chunk },
    { name: "utf8-2.json", size: 1, text: async () => chunk },
    { name: "utf8-3.json", size: 1, text: async () => chunk }
  ]);

  assert.equal(stats.booksProcessed, 0);
  assert.ok(stats.errors.some((e) => /utf8-3\.json/i.test(e) && /50 MB/i.test(e)));
  runtime.clearTimers();
});

test("provideModel.openFilePicker guards non-string event objects and reuses #lrs-file-input-unified", () => {
  let capturedModel = null;
  const prevDoc = globalThis.document;
  const calls = [];
  const guideEl = { textContent: "" };
  const sourceSelectEl = { value: "auto", addEventListener() {} };
  const unifiedInput = {
    id: "lrs-file-input-unified",
    accept: "",
    value: "x",
    onchange: null,
    setAttribute(k, v) {
      if (k === "accept") this.accept = v;
    },
    click() {
      calls.push({ id: this.id, accept: this.accept, selected: sourceSelectEl.value });
    }
  };
  const doc = {
    activeElement: null,
    head: { appendChild() {} },
    documentElement: { setAttribute() {} },
    getElementById(id) {
      if (id === "lrs-file-input-unified") return unifiedInput;
      if (id === "lrs-file-source-select") return sourceSelectEl;
      if (id === "lrs-import-guide") return guideEl;
      return null;
    },
    querySelectorAll() {
      return [];
    },
    createElement() {
      return { id: "", textContent: "" };
    },
    addEventListener() {},
    removeEventListener() {}
  };
  globalThis.document = doc;
  try {
    const env = createBaseMockLogseq(
      {},
      {
        onProvideModel(m) {
          capturedModel = m;
        }
      }
    );
    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry,
      engine,
      ui
    });
    runtime.start();

    capturedModel.openFilePicker({ type: "click" });
    capturedModel.openFilePicker("kindle");
    assert.equal(calls.length, 2);
    assert.equal(calls[0].id, "lrs-file-input-unified");
    assert.equal(calls[0].selected, "auto");
    assert.match(calls[0].accept, /\.txt/i);
    assert.match(calls[0].accept, /\.json/i);
    assert.equal(calls[1].id, "lrs-file-input-unified");
    assert.equal(calls[1].selected, "kindle");
    assert.equal(calls[1].accept, registry.getAdapter("kindle").fileAccept);
    assert.equal(unifiedInput.value, "");
    runtime.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("hasCompletedManualSync is persisted per graph after manual remote sync and file import", async () => {
  const store = new Map();
  const restoreLS = withMockLocalStorage(store);
  try {
    const remote = {
      id: "grimmory",
      name: "Grimmory",
      kind: "remote",
      isConfigured: () => true,
      async fetch() {
        return [];
      }
    };
    const env = createBaseMockLogseq({}, { graphName: "GraphOne" });
    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([remote, ...registry.getFileAdapters()]),
      engine,
      ui
    });
    runtime.start();
    await Promise.resolve();

    // Silent auto-sync does NOT mark manual sync complete
    await runtime.runRemoteSync({ silent: true });
    const savedAfterSilent = store.get("logseq-reading-sync:state:graphone");
    assert.equal(savedAfterSilent ? JSON.parse(savedAfterSilent).hasCompletedManualSync : false, false);

    // Manual remote sync marks it true
    await runtime.runRemoteSync({ silent: false });
    const saved1 = JSON.parse(store.get("logseq-reading-sync:state:graphone"));
    assert.equal(saved1.hasCompletedManualSync, true);

    // Switch graph -> separate key, set via file import
    env.setGraphName("GraphTwo");
    env.triggerGraphChanged();
    await Promise.resolve();
    await Promise.resolve();
    const libbyText = JSON.stringify({
      title: { text: "Persisted Book", titleId: "p-1" },
      highlights: [{ chapter: "Ch 1", quote: "Saved quote." }]
    });
    await runtime.importFileWithAdapter("libby", "book.json", libbyText);
    const saved2 = JSON.parse(store.get("logseq-reading-sync:state:graphtwo"));
    assert.equal(saved2.hasCompletedManualSync, true);
    runtime.clearTimers();
  } finally {
    restoreLS();
  }
});

test("importFilesWithAdapter dry-run previews without writing and confirmPendingPreview commits", async () => {
  const env = createBaseMockLogseq({ grimmoryEnabled: false });
  const runtime = createRuntime({ logseq: env.mockLogseq, registry, engine, ui });
  runtime.start();

  const fileText = JSON.stringify({
    title: { text: "Preview Book", titleId: "prev-1" },
    highlights: [{ chapter: "Ch 1", quote: "Look before you leap." }]
  });

  const preview = await runtime.importFilesWithAdapter(
    "libby",
    [{ name: "preview.json", size: fileText.length, text: async () => fileText }],
    { dryRun: true }
  );

  assert.equal(preview.sourceType, "file");
  assert.equal(preview.adapterId, "libby");
  assert.equal(preview.confirmLabel, "Import 1 Note (1 Book)");
  assert.equal(preview.sourceLabel, "Libby (Reading Journey) (preview.json)");
  assert.equal(preview.graphName, "Demo");
  assert.equal(preview.totalAdded, 1);
  assert.equal(preview.totalUpdated, 0);
  assert.equal(env.writeOps.length, 0);
  assert.equal(env.pages.size, 0);

  const committed = await runtime.confirmPendingPreview();
  assert.equal(committed.added, 1);
  assert.ok(env.pages.has("preview book"));
  assert.ok(env.writeOps.length > 0);
  runtime.clearTimers();
});

test("toast suppression hides redundant interactive toasts while panelOpen is true", async () => {
  const { doc } = createMockDocument();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const remote = {
      id: "custom-remote",
      name: "Custom",
      kind: "remote",
      isConfigured: () => true,
      async fetch() {
        return [
          {
            book: model.normalizeBook({ sourceId: "custom-remote", externalBookId: "c:1", title: "Toast Book" }),
            entries: [model.normalizeEntry({ sourceId: "custom-remote", syncId: "c:H:1", text: "Quote" })]
          }
        ];
      }
    };

    const env = createBaseMockLogseq();
    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([remote]),
      engine,
      ui
    });
    runtime.start();

    // Panel open + fromPanel -> toast suppressed
    runtime.openPanel();
    await runtime.runRemoteSync({ silent: false, fromPanel: true });
    assert.equal(env.messages.length, 0);

    // Panel open + background sync (silent: true) -> toast still shown when new items added
    await runtime.runRemoteSync({ silent: true });
    const countAfterBg = env.messages.length;
    // Note: entry already synced so unchanged -> test forceToast explicitly
    await runtime.runRemoteSync({ silent: false, forceToast: true });
    assert.equal(env.messages.length, countAfterBg + 1);

    // Panel closed + fromPanel -> toast shown
    runtime.closePanel();
    await runtime.runRemoteSync({ silent: false, fromPanel: true });
    assert.equal(env.messages.length, countAfterBg + 2);
    runtime.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("generic security warnings call adapter.getSecurityWarnings for any remote adapter", async () => {
  let calledWith = null;
  const customRemote = {
    id: "custom-server",
    name: "CustomServer",
    kind: "remote",
    isConfigured: () => true,
    getSecurityWarnings(settings) {
      calledWith = settings.customUrl;
      return settings.customUrl && settings.customUrl.startsWith("http://")
        ? "CustomServer uses insecure HTTP."
        : "";
    },
    async fetch() {
      return [];
    }
  };

  const env = createBaseMockLogseq({ customUrl: "http://custom.local" });
  const runtime = createRuntime({
    logseq: env.mockLogseq,
    registry: createIsolatedRegistry([customRemote]),
    engine,
    ui
  });
  runtime.start();

  const res = await runtime.runRemoteSync({ silent: false });
  assert.equal(calledWith, "http://custom.local");
  assert.ok(res.warnings.includes("CustomServer uses insecure HTTP."));
  runtime.clearTimers();
});

test("runtime subscribes to ui:visible:changed, disposes with off(), and togglePanel syncs api.isMainUIVisible", async () => {
  const { doc } = createMockDocument();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const handlers = new Map();
    const offCalls = [];
    let beforeUnloadFn = null;
    const remote = {
      id: "vis-remote",
      name: "VisRemote",
      kind: "remote",
      isConfigured: () => true,
      async fetch() {
        return [
          {
            book: model.normalizeBook({ sourceId: "vis-remote", externalBookId: "v:1", title: "Vis Book" }),
            entries: [model.normalizeEntry({ sourceId: "vis-remote", syncId: "v:H:1", text: "Quote" })]
          }
        ];
      }
    };

    const env = createBaseMockLogseq();
    env.mockLogseq.isMainUIVisible = false;
    env.mockLogseq.on = (ev, fn) => {
      handlers.set(ev, fn);
    };
    env.mockLogseq.off = (ev, fn) => {
      offCalls.push({ ev, fn });
      if (handlers.get(ev) === fn) handlers.delete(ev);
    };
    env.mockLogseq.beforeunload = (fn) => {
      beforeUnloadFn = fn;
    };

    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([remote]),
      engine,
      ui
    });
    runtime.start();

    assert.equal(typeof handlers.get("ui:visible:changed"), "function");
    const visHandler = handlers.get("ui:visible:changed");

    // Host opens main UI -> panelOpen becomes true -> fromPanel toast is suppressed
    visHandler({ visible: true });
    await runtime.runRemoteSync({ silent: false, fromPanel: true });
    assert.equal(env.messages.length, 0);

    // Host closes main UI externally without event, updating isMainUIVisible to false
    env.mockLogseq.isMainUIVisible = false;
    // togglePanel syncs with isMainUIVisible (false -> toggles to true), so toast is suppressed
    runtime.togglePanel();
    await runtime.runRemoteSync({ silent: false, fromPanel: true });
    assert.equal(env.messages.length, 0);

    // Now isMainUIVisible is true -> togglePanel toggles to false -> toast is shown
    env.mockLogseq.isMainUIVisible = true;
    runtime.togglePanel();
    await runtime.runRemoteSync({ silent: false, fromPanel: true });
    assert.equal(env.messages.length, 1);

    // Disposes with api.off("ui:visible:changed", onVis) on beforeunload
    assert.equal(typeof beforeUnloadFn, "function");
    await beforeUnloadFn();
    assert.equal(offCalls.length, 1);
    assert.equal(offCalls[0].ev, "ui:visible:changed");
    assert.equal(offCalls[0].fn, visHandler);
    runtime.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("cancelling File B import clears File A pendingFilePayloads and preview; empty dry-run clears pendingFilePayloads", async () => {
  const { doc, root } = createMockDocument();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const env = createBaseMockLogseq({ grimmoryEnabled: false });
    const runtime = createRuntime({ logseq: env.mockLogseq, registry, engine, ui });
    runtime.start();

    const fileAText = JSON.stringify({
      title: { text: "File A Book", titleId: "a-1" },
      highlights: [{ chapter: "Ch 1", quote: "Should not commit after File B cancels." }]
    });

    // Preview File A
    const previewA = await runtime.importFilesWithAdapter(
      "libby",
      [{ name: "fileA.json", size: fileAText.length, text: async () => fileAText }],
      { dryRun: true }
    );
    assert.equal(previewA.totalAdded, 1);
    assert.ok(root.innerHTML.includes('id="lrs-preview-card"'));

    // Start File B preview and cancel while reading File B
    const readDeferred = createDeferred();
    const fileBPromise = runtime.importFilesWithAdapter(
      "libby",
      [{ name: "fileB.json", size: 100, text: () => readDeferred.promise }],
      { dryRun: true }
    );
    runtime.cancelActiveSync();
    readDeferred.resolve(
      JSON.stringify({
        title: { text: "File B Book", titleId: "b-1" },
        highlights: [{ chapter: "Ch 1", quote: "Cancelled." }]
      })
    );
    const resB = await fileBPromise;
    assert.equal(resB.aborted, true);
    assert.equal(root.innerHTML.includes('id="lrs-preview-card"'), false);

    // confirmPendingPreview must NOT commit stale File A payloads
    const afterCancelConfirm = await runtime.confirmPendingPreview();
    assert.equal(afterCancelConfirm, null); // no remote configured -> does not fall back to File A
    assert.equal(env.pages.has("file a book"), false);
    assert.equal(env.writeOps.length, 0);

    // Test 0-added, 0-updated dry-run clears pendingFilePayloads:
    // Make mock Editor track nested children and block properties so re-import yields 0 added / 0 updated
    let nextChildId = 1000;
    const origAppend = env.mockLogseq.Editor.appendBlockInPage;
    env.mockLogseq.Editor.appendBlockInPage = async (uuid, content) => {
      const b = await origAppend(uuid, content);
      b.properties = {};
      return b;
    };
    env.mockLogseq.Editor.insertBlock = async (targetUuid, content, opts) => {
      env.writeOps.push({ op: "insertBlock", content });
      const b = {
        id: nextChildId++,
        uuid: `bc-${nextChildId}`,
        parentUuid: targetUuid,
        content,
        title: content,
        properties: (opts && opts.properties) ? { ...opts.properties } : {},
        children: []
      };
      env.blocks.set(b.uuid, b);
      const parent = env.blocks.get(targetUuid);
      if (parent && opts && !opts.sibling) {
        parent.children.push(b);
      } else if (parent && opts && opts.sibling) {
        const gp = env.blocks.get(parent.parentUuid);
        if (gp) gp.children.push(b);
      }
      return b;
    };
    env.mockLogseq.Editor.upsertBlockProperty = async (uuid, key, val) => {
      env.writeOps.push({ op: "upsertBlockProperty" });
      const b = env.blocks.get(uuid);
      if (b) {
        b.properties = b.properties || {};
        b.properties[key] = val;
      }
    };
    env.mockLogseq.Editor.getPageBlocksTree = async (uuid) =>
      Array.from(env.blocks.values()).filter((b) => b.parentUuid === uuid);

    await runtime.importFileWithAdapter("libby", "fileA.json", fileAText, { dryRun: false });
    assert.equal(env.pages.has("file a book"), true);
    const writeCountAfterReal = env.writeOps.length;

    const emptyPreview = await runtime.importFileWithAdapter("libby", "fileA.json", fileAText, {
      dryRun: true
    });
    assert.equal(emptyPreview.totalAdded, 0);
    assert.equal(emptyPreview.totalUpdated, 0);

    // confirmPendingPreview must not re-commit File A payloads
    const confirmEmpty = await runtime.confirmPendingPreview();
    assert.equal(confirmEmpty, null);
    assert.equal(env.writeOps.length, writeCountAfterReal);
    runtime.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("createProgressHandler emits friendly labels and 1-indexed book counts during sync and preview", async () => {
  const statusUpdates = [];
  const statusTextEl = {
    id: "lrs-status-text",
    _text: "",
    set textContent(v) {
      this._text = String(v);
      statusUpdates.push(this._text);
    },
    get textContent() {
      return this._text;
    }
  };
  const liveEl = { id: "lrs-live-region", textContent: "", setAttribute() {} };
  const root = { innerHTML: "" };
  const styleEl = { id: "", textContent: "" };
  const prevDoc = globalThis.document;
  globalThis.document = {
    activeElement: null,
    head: { appendChild() {} },
    body: { appendChild() {} },
    documentElement: { setAttribute() {} },
    getElementById(id) {
      if (id === "lrs-root") return root;
      if (id === "lrs-iframe-styles") return styleEl;
      if (id === "lrs-status-text") return statusTextEl;
      if (id === "lrs-live-region") return liveEl;
      return null;
    },
    querySelectorAll() {
      return [];
    },
    createElement() {
      return { id: "", textContent: "", setAttribute() {} };
    },
    addEventListener() {},
    removeEventListener() {}
  };
  try {
    const remote = {
      id: "prog-remote",
      name: "ProgRemote",
      kind: "remote",
      isConfigured: () => true,
      async fetch() {
        return [
          {
            book: model.normalizeBook({ sourceId: "prog-remote", externalBookId: "p:1", title: "Dune" }),
            entries: [model.normalizeEntry({ sourceId: "prog-remote", syncId: "p:H:1", text: "Quote 1" })]
          },
          {
            book: model.normalizeBook({ sourceId: "prog-remote", externalBookId: "p:2", title: "Foundation" }),
            entries: [model.normalizeEntry({ sourceId: "prog-remote", syncId: "p:H:2", text: "Quote 2" })]
          }
        ];
      }
    };

    const env = createBaseMockLogseq();
    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([remote]),
      engine,
      ui
    });
    runtime.start();

    await runtime.runRemoteSync({ silent: false, dryRun: true });
    assert.ok(statusUpdates.includes("Checking your graph…"));
    assert.ok(statusUpdates.includes("Previewing (1/2): Dune…"));
    assert.ok(statusUpdates.includes("Previewing (2/2): Foundation…"));
    assert.ok(statusUpdates.includes("Finishing up…"));

    statusUpdates.length = 0;
    await runtime.runRemoteSync({ silent: false, dryRun: false });
    assert.ok(statusUpdates.includes("Checking your graph…"));
    assert.ok(statusUpdates.includes("Syncing (1/2): Dune…"));
    assert.ok(statusUpdates.includes("Syncing (2/2): Foundation…"));
    assert.ok(statusUpdates.includes("Finishing up…"));
    assert.equal(statusUpdates.some((s) => /\b(schema|book|done)\b/i.test(s)), false);
    runtime.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("SETTINGS_SCHEMA and command palette use Wave 2 novice-friendly copy", () => {
  const byKey = new Map(SETTINGS_SCHEMA.map((s) => [s.key, s]));
  assert.equal(byKey.get("bookTag").title, "Book tag");
  assert.match(byKey.get("autoSyncIntervalMinutes").description, /up to 1 week \/ 10,080 minutes/i);
  assert.match(byKey.get("autoSyncIntervalMinutes").description, /turn off/i);
  assert.match(byKey.get("quoteStyle").description, /Logseq Database and Markdown graphs/i);
  assert.match(byKey.get("quoteTag").description, /Logseq Database graph/i);
  assert.match(byKey.get("linkNewHighlightsInJournal").description, /grouped 'Reading Sync' parent block/i);
  assert.equal(byKey.get("createMissingMetadataProperties").description.includes("Database properties"), true);
  assert.doesNotMatch(byKey.get("createMissingMetadataProperties").description, /\bDB properties\b/i);
  assert.equal(byKey.has("grimmoryPassword"), false);
  assert.match(byKey.get("remoteConnectionsHeading").description, /never stored in Logseq settings/i);

  const commands = [];
  const env = createBaseMockLogseq();
  env.mockLogseq.App.registerCommandPalette = (opts) => {
    commands.push(opts);
  };
  const runtime = createRuntime({
    logseq: env.mockLogseq,
    registry: createIsolatedRegistry([]),
    engine,
    ui
  });
  runtime.start();
  const previewCmd = commands.find((c) => c.key === "reading-sync-preview");
  assert.ok(previewCmd);
  assert.equal(previewCmd.label, "Reading Sync: Preview Changes");
  const currentBookCmd = commands.find((c) => c.key === "reading-sync-current-book");
  assert.ok(currentBookCmd);
  assert.equal(currentBookCmd.label, "Reading Sync: Sync Current Book");
  runtime.clearTimers();
});

test("static check: src/entry.js imports auth-store, all 6 remote adapters, and all 8 file adapters with generic-json.js before readwise-csv.js and readwise-csv.js strictly last, and HTML loads bundles cleanly", () => {
  const entry = fs.readFileSync(path.join(ROOT, "src", "entry.js"), "utf8");
  const modelIdx = entry.indexOf('"./model.js"');
  const authIdx = entry.indexOf('"./auth-store.js"');
  const registryIdx = entry.indexOf('"./adapters/registry.js"');
  assert.ok(modelIdx > 0 && authIdx > modelIdx && registryIdx > authIdx, "auth-store.js must import after model.js and before registry.js");

  const matches = Array.from(entry.matchAll(/import\s+"\.\/adapters\/([^"]+\.js)";/g)).map(
    (m) => m[1]
  );
  assert.deepEqual(matches, [
    "grimmory.js",
    "readwise.js",
    "kavita.js",
    "wallabag.js",
    "karakeep.js",
    "webdav.js",
    "kindle.js",
    "koreader.js",
    "kobo.js",
    "readest.js",
    "moonreader.js",
    "libby.js",
    "generic-json.js",
    "readwise-csv.js"
  ]);
  assert.ok(
    matches.indexOf("generic-json.js") < matches.indexOf("readwise-csv.js"),
    "generic-json.js must be imported strictly before readwise-csv.js"
  );
  const lastAdapterIdx = entry.indexOf("readwise-csv.js");
  const engineIdx = entry.indexOf("./sync-engine.js");
  const uiIdx = entry.indexOf("./ui.js");
  const indexIdx = entry.indexOf("../index.js");
  assert.ok(lastAdapterIdx > 0 && engineIdx > lastAdapterIdx && uiIdx > engineIdx && indexIdx > uiIdx);

  const rootHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  assert.equal(rootHtml.includes("./node_modules/@logseq/libs/dist/lsplugin.user.js"), true);
  assert.equal(rootHtml.includes("./dist/index.js"), true);
  assert.equal(/<script\s+src="\.\/src\//.test(rootHtml), false, "index.html must load bundled ./dist/index.js instead of individual src/ scripts");

  const distHtml = fs.readFileSync(path.join(ROOT, "dist", "index.html"), "utf8");
  assert.equal(distHtml.includes("./vendor/lsplugin.user.js"), true);
  assert.equal(distHtml.includes("./index.js"), true);
  assert.equal(distHtml.includes("node_modules/"), false, "dist/index.html must have zero node_modules/ references");
});

test("SETTINGS_SCHEMA includes skipDeletedEntries defaulting to true under Automatic Sync & Safety", () => {
  const byKey = new Map(SETTINGS_SCHEMA.map((s) => [s.key, s]));
  const setting = byKey.get("skipDeletedEntries");
  assert.ok(setting, "Missing skipDeletedEntries setting");
  assert.equal(setting.type, "boolean");
  assert.equal(setting.default, true);
  assert.equal(setting.title, "Don't re-import notes you delete in Logseq");
  assert.match(setting.description, /Remembers notes that have already been synced/i);
  const autoIdx = SETTINGS_SCHEMA.findIndex((s) => s.key === "autoSyncSafetyHeading");
  const layoutIdx = SETTINGS_SCHEMA.findIndex((s) => s.key === "noteLayoutHeading");
  const skipIdx = SETTINGS_SCHEMA.findIndex((s) => s.key === "skipDeletedEntries");
  assert.ok(skipIdx > autoIdx && skipIdx < layoutIdx);
});

test("autoDetectAndImportFiles routes all supported formats accurately and rejects unrecognized files", async () => {
  const env = createBaseMockLogseq({ grimmoryEnabled: false });
  const runtime = createRuntime({ logseq: env.mockLogseq, registry, engine, ui });
  runtime.start();

  const makeFile = (name, content) => ({
    name,
    size: Buffer.byteLength(content, "utf8"),
    async text() {
      return content;
    }
  });

  const luaContent = [
    "return {",
    '  ["doc_props"] = { ["title"] = "KOReader Test Book", ["authors"] = "A. Author" },',
    '  ["annotations"] = {',
    '    { ["text"] = "Highlight from KOReader.", ["pageno"] = 12, ["chapter"] = "Intro", ["datetime"] = "2026-01-01 10:00:00" }',
    "  }",
    "}"
  ].join("\n");
  const kindleContent = [
    "Kindle Test Book (K. Author)",
    "- Your Highlight on page 5 | Location 100-105 | Added on Monday, January 1, 2026 10:00:00 AM",
    "",
    "Highlight from Kindle.",
    "=========="
  ].join("\r\n");
  const moonContent = [
    "#",
    "1",
    "Moon Test Book",
    "/books/moon.epub",
    "moon.epub",
    "Chapter 1",
    "1",
    "10",
    "20",
    "-256",
    "1700000000000",
    "My moon note",
    "Highlight from Moon+.",
    "0",
    "0"
  ].join("\n");
  const koboContent = [
    '<annotationSet xmlns="http://ns.adobe.com/digitaleditions/annotations">',
    "  <publication><dc:title>Kobo Test Book</dc:title><dc:creator>K. Creator</dc:creator></publication>",
    "  <annotation>",
    "    <dc:date>2026-01-01T10:00:00Z</dc:date>",
    "    <target><fragment><text>Highlight from Kobo.</text></fragment></target>",
    "  </annotation>",
    "</annotationSet>"
  ].join("\n");
  const readwiseCsvContent = [
    "Highlight,Book Title,Book Author,Amazon Book ID,Note,Color,Tags,Location Type,Location,Highlighted at,Document tags",
    '"Highlight from Readwise.","Readwise Test Book","R. Author","","Note here","yellow","","page","42","2026-01-01T10:00:00Z",""'
  ].join("\n");
  const libbyContent = JSON.stringify({
    title: { text: "Libby Test Book", titleId: "lib-99" },
    highlights: [{ chapter: "Ch 1", quote: "Highlight from Libby." }]
  });

  const cases = [
    ["metadata.epub.lua", luaContent, "koreader"],
    ["My Clippings.txt", kindleContent, "kindle"],
    ["notes.mrexpt", moonContent, "moonreader"],
    ["book.annot", koboContent, "kobo"],
    ["readwise-export.csv", readwiseCsvContent, "readwise-csv"],
    ["libby-journey.json", libbyContent, "libby"]
  ];

  for (const [name, content, expectedAdapter] of cases) {
    const preview = await runtime.autoDetectAndImportFiles([makeFile(name, content)], { dryRun: true });
    assert.equal(preview.sourceType, "file", `Expected file preview for ${name}`);
    assert.equal(preview.adapterId, expectedAdapter, `Expected ${name} to route to ${expectedAdapter}`);
    assert.ok(preview.totalAdded >= 1, `Expected >= 1 added entry for ${name}`);
  }

  // Unrecognized file returns friendly error listing supported apps
  const badRes = await runtime.autoDetectAndImportFiles(
    [makeFile("mystery.xyz", "totally unrecognized data payload")],
    { dryRun: true }
  );
  assert.equal(badRes.booksProcessed, 0);
  assert.equal(badRes.errors.length, 1);
  assert.match(badRes.errors[0], /Could not recognize/i);
  assert.match(badRes.errors[0], /Kindle/i);
  assert.match(badRes.errors[0], /KOReader/i);
  assert.match(badRes.errors[0], /Readwise|CSV/i);

  // Binary adapter receives Uint8Array fileBytes via arrayBuffer()
  let receivedBytes = null;
  const binAdapter = {
    id: "bin-test",
    name: "BinTest",
    kind: "file",
    readAsBinary: true,
    canHandleFile: (name) => name.endsWith(".bin"),
    async fetch({ fileBytes }) {
      receivedBytes = fileBytes;
      return [
        {
          book: model.normalizeBook({ sourceId: "bin-test", externalBookId: "bin:1", title: "Bin Book" }),
          entries: [model.normalizeEntry({ sourceId: "bin-test", syncId: "bin:H:1", text: "Binary ok" })]
        }
      ];
    }
  };
  const binRuntime = createRuntime({
    logseq: env.mockLogseq,
    registry: createIsolatedRegistry([binAdapter]),
    engine,
    ui
  });
  binRuntime.start();
  await binRuntime.autoDetectAndImportFiles(
    [
      {
        name: "data.bin",
        size: 4,
        text: async () => "abcd",
        arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer
      }
    ],
    { dryRun: true }
  );
  assert.ok(receivedBytes instanceof Uint8Array);
  assert.deepEqual(Array.from(receivedBytes), [1, 2, 3, 4]);

  runtime.clearTimers();
  binRuntime.clearTimers();
});

test("ignoredBooks persistence, preview ignore/clear buttons, and selectedBookIds passing", async () => {
  const store = new Map();
  const restoreLS = withMockLocalStorage(store);
  const prevDoc = globalThis.document;

  const elements = new Map();
  const listeners = new Map();
  const checkboxA = {
    checked: true,
    value: "on",
    getAttribute: (k) => (k === "data-preview-book-id" ? "g:1" : null),
    addEventListener: (ev, fn) => listeners.set(`cb-a:${ev}`, fn)
  };
  const checkboxB = {
    checked: true,
    value: "on",
    getAttribute: (k) => (k === "data-preview-book-id" ? "g:2" : null),
    addEventListener: (ev, fn) => listeners.set(`cb-b:${ev}`, fn)
  };
  const ignoreBtnA = {
    getAttribute: (k) =>
      k === "data-ignore-book-id" ? "g:1" : k === "data-ignore-book-title" ? "Book One" : null,
    addEventListener: (ev, fn) => listeners.set(`ign-a:${ev}`, fn)
  };
  const clearIgnoredBtn = {
    addEventListener: (ev, fn) => listeners.set(`clear-ign:${ev}`, fn)
  };
  const confirmBtn = {
    disabled: false,
    textContent: "Confirm & Sync",
    addEventListener: () => {}
  };
  const totalsEl = { textContent: "" };
  const root = { innerHTML: "" };
  const styleEl = { id: "", textContent: "" };

  elements.set("lrs-root", root);
  elements.set("lrs-iframe-styles", styleEl);
  elements.set("lrs-clear-ignored-btn", clearIgnoredBtn);
  elements.set("lrs-confirm-sync-btn", confirmBtn);

  globalThis.document = {
    activeElement: null,
    head: { appendChild() {} },
    documentElement: { setAttribute() {} },
    getElementById: (id) => elements.get(id) || null,
    querySelector: (sel) => (sel === ".lrs-preview-totals" ? totalsEl : null),
    querySelectorAll: (sel) => {
      if (sel === ".lrs-preview-checkbox") return [checkboxA, checkboxB];
      if (sel === ".lrs-preview-ignore-btn") return [ignoreBtnA];
      return [];
    },
    createElement: () => ({ id: "", textContent: "", setAttribute() {} }),
    addEventListener() {},
    removeEventListener() {}
  };

  try {
    const remote = {
      id: "sel-remote",
      name: "SelRemote",
      kind: "remote",
      isConfigured: () => true,
      async fetch() {
        return [
          {
            book: model.normalizeBook({ sourceId: "sel-remote", externalBookId: "g:1", title: "Book One" }),
            entries: [model.normalizeEntry({ sourceId: "sel-remote", syncId: "g:H:1", text: "One" })]
          },
          {
            book: model.normalizeBook({ sourceId: "sel-remote", externalBookId: "g:2", title: "Book Two" }),
            entries: [model.normalizeEntry({ sourceId: "sel-remote", syncId: "g:H:2", text: "Two" })]
          }
        ];
      }
    };

    const env = createBaseMockLogseq({}, { graphName: "SelectiveGraph" });
    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([remote]),
      engine,
      ui
    });
    runtime.start();

    // Preview both books, uncheck Book One -> confirm syncs ONLY Book Two
    const preview = await runtime.runRemoteSync({ silent: false, dryRun: true });
    assert.equal(preview.syncedBooks.length, 2);
    checkboxA.checked = false;
    listeners.get("cb-a:change")();
    assert.equal(confirmBtn.textContent, "Sync 1 Note (1 Book)");
    assert.match(totalsEl.textContent, /1 of 2 books selected/);
    assert.match(totalsEl.textContent, /1 new/);

    const commitRes = await runtime.confirmPendingPreview();
    assert.equal(commitRes.booksProcessed, 1);
    assert.equal(env.pages.has("book one"), false);
    assert.equal(env.pages.has("book two"), true);

    // Re-preview -> ignore Book One via button -> persisted in localStorage
    await runtime.runRemoteSync({ silent: false, dryRun: true });
    listeners.get("ign-a:click")();
    const persistedAfterIgnore = JSON.parse(store.get("logseq-reading-sync:state:selectivegraph"));
    assert.deepEqual(persistedAfterIgnore.ignoredBooks, [{ id: "g:1", title: "Book One" }]);

    // Next sync skips ignored Book One automatically
    const afterIgnorePreview = await runtime.runRemoteSync({ silent: false, dryRun: true });
    assert.equal(afterIgnorePreview.syncedBooks.length, 1);
    assert.equal(afterIgnorePreview.syncedBooks[0].title, "Book Two");

    // Click #lrs-clear-ignored-btn -> clears ignoredBooks and persists
    listeners.get("clear-ign:click")();
    const persistedAfterClear = JSON.parse(store.get("logseq-reading-sync:state:selectivegraph"));
    assert.deepEqual(persistedAfterClear.ignoredBooks, []);

    const afterClearPreview = await runtime.runRemoteSync({ silent: false, dryRun: true });
    assert.equal(afterClearPreview.syncedBooks.length, 2);
    runtime.clearTimers();
  } finally {
    globalThis.document = prevDoc;
    restoreLS();
  }
});

test("incremental cursor envelope persists nextCursor and supports fullResync: true", async () => {
  const store = new Map();
  const restoreLS = withMockLocalStorage(store);
  try {
    const receivedCtxs = [];
    const cursorRemote = {
      id: "cursor-remote",
      name: "CursorRemote",
      kind: "remote",
      isConfigured: () => true,
      async fetch(ctx) {
        receivedCtxs.push({
          cursor: ctx.cursor,
          since: ctx.since,
          returnEnvelope: ctx.returnEnvelope,
          fullResync: ctx.fullResync
        });
        const nextCursor =
          receivedCtxs.length === 1 ? "2026-01-10T00:00:00.000Z" : "2026-01-20T00:00:00.000Z";
        return {
          payloads: [
            {
              book: model.normalizeBook({ sourceId: "cursor-remote", externalBookId: "c:1", title: "Cursor Book" }),
              entries: [model.normalizeEntry({ sourceId: "cursor-remote", syncId: "c:H:1", text: "Quote" })]
            }
          ],
          nextCursor
        };
      }
    };

    const env = createBaseMockLogseq({}, { graphName: "CursorGraph" });
    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([cursorRemote]),
      engine,
      ui
    });
    runtime.start();

    // Dry-run receives envelope but must NOT persist cursor
    await runtime.runRemoteSync({ silent: false, dryRun: true });
    assert.equal(receivedCtxs[0].returnEnvelope, true);
    assert.equal(receivedCtxs[0].fullResync, false);
    assert.equal(store.has("logseq-reading-sync:state:cursorgraph"), false);

    // Real sync persists nextCursor
    await runtime.runRemoteSync({ silent: false });
    const saved1 = JSON.parse(store.get("logseq-reading-sync:state:cursorgraph"));
    assert.equal(saved1.adapterCursors["cursor-remote"], "2026-01-20T00:00:00.000Z");

    // Next incremental sync passes saved cursor/since
    await runtime.runRemoteSync({ silent: false });
    assert.equal(receivedCtxs[2].cursor, "2026-01-20T00:00:00.000Z");
    assert.equal(receivedCtxs[2].since, "2026-01-20T00:00:00.000Z");
    assert.equal(receivedCtxs[2].fullResync, false);

    // fullResync omits cursor/since and passes fullResync: true
    await runtime.runRemoteSync({ silent: false, fullResync: true });
    assert.equal(receivedCtxs[3].cursor, undefined);
    assert.equal(receivedCtxs[3].since, undefined);
    assert.equal(receivedCtxs[3].fullResync, true);

    runtime.clearTimers();
  } finally {
    restoreLS();
  }
});

test("skipDeletedEntries persists tombstoneSyncIds, skips tombstoned notes, and resets cleanly", async () => {
  const store = new Map();
  const restoreLS = withMockLocalStorage(store);
  try {
    const remote = {
      id: "tomb-remote",
      name: "TombRemote",
      kind: "remote",
      isConfigured: () => true,
      async fetch() {
        return [
          {
            book: model.normalizeBook({ sourceId: "tomb-remote", externalBookId: "t:1", title: "Tomb Book" }),
            entries: [model.normalizeEntry({ sourceId: "tomb-remote", syncId: "t:H:1", text: "Deleted later" })]
          }
        ];
      }
    };

    const env = createBaseMockLogseq({ skipDeletedEntries: true }, { graphName: "TombGraph" });
    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([remote]),
      engine,
      ui
    });
    runtime.start();

    const first = await runtime.runRemoteSync({ silent: false });
    assert.equal(first.added, 1);
    const savedState = JSON.parse(store.get("logseq-reading-sync:state:tombgraph"));
    assert.equal(savedState.tombstoneSyncIds, undefined, "tombstones must be stored under isolated key");
    const savedTombs = JSON.parse(store.get(`${TOMBSTONES_KEY_PREFIX}tombgraph`));
    assert.ok(savedTombs.includes("t:H:1"));

    // Simulate user deleting the note block in Logseq by clearing blocks map
    env.blocks.clear();
    const second = await runtime.runRemoteSync({ silent: false });
    assert.equal(second.added, 0);
    assert.equal(second.skippedDeleted, 1);

    // Reset tombstones -> note can be re-imported again
    runtime.resetTombstones();
    const savedAfterReset = JSON.parse(store.get(`${TOMBSTONES_KEY_PREFIX}tombgraph`));
    assert.deepEqual(savedAfterReset, []);
    const third = await runtime.runRemoteSync({ silent: false });
    assert.equal(third.added, 1);
    assert.equal(third.skippedDeleted, 0);

    runtime.clearTimers();
  } finally {
    restoreLS();
  }
});

test("syncHistory records completed syncs and caps persisted history at 10 runs", async () => {
  const store = new Map();
  const restoreLS = withMockLocalStorage(store);
  try {
    let runNum = 0;
    const remote = {
      id: "hist-remote",
      name: "HistRemote",
      kind: "remote",
      isConfigured: () => true,
      async fetch() {
        runNum++;
        return [
          {
            book: model.normalizeBook({ sourceId: "hist-remote", externalBookId: `h:${runNum}`, title: `Book ${runNum}` }),
            entries: [model.normalizeEntry({ sourceId: "hist-remote", syncId: `h:H:${runNum}`, text: `Note ${runNum}` })]
          }
        ];
      }
    };

    const env = createBaseMockLogseq({}, { graphName: "HistoryGraph" });
    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([remote]),
      engine,
      ui
    });
    runtime.start();

    for (let i = 0; i < 12; i++) {
      await runtime.runRemoteSync({ silent: false });
    }
    const saved = JSON.parse(store.get("logseq-reading-sync:state:historygraph"));
    assert.equal(saved.syncHistory.length, 10);
    assert.equal(saved.syncHistory[0].source, "HistRemote");
    assert.equal(saved.syncHistory[0].ok, true);
    assert.equal(saved.syncHistory[0].added, 1);
    assert.equal(saved.syncHistory[0].bookCount, 1);
    assert.ok(saved.syncHistory[0].timestamp);

    runtime.clearTimers();
  } finally {
    restoreLS();
  }
});

test("syncCurrentBook matches open page by sync id, ISBN, or title and syncs only that book", async () => {
  let currentPage = null;
  const remote = {
    id: "cur-remote",
    name: "CurRemote",
    kind: "remote",
    isConfigured: () => true,
    async fetch() {
      return [
        {
          book: model.normalizeBook({
            sourceId: "cur-remote",
            externalBookId: "cur:1",
            title: "First Book",
            isbn: "9780143127550"
          }),
          entries: [model.normalizeEntry({ sourceId: "cur-remote", syncId: "cur:H:1", text: "First quote" })]
        },
        {
          book: model.normalizeBook({
            sourceId: "cur-remote",
            externalBookId: "cur:2",
            title: "Second Book",
            isbn: "9780441172719"
          }),
          entries: [model.normalizeEntry({ sourceId: "cur-remote", syncId: "cur:H:2", text: "Second quote" })]
        }
      ];
    }
  };

  const env = createBaseMockLogseq();
  env.mockLogseq.Editor.getCurrentPage = async () => currentPage;
  const runtime = createRuntime({
    logseq: env.mockLogseq,
    registry: createIsolatedRegistry([remote]),
    engine,
    ui
  });
  runtime.start();

  // No page open -> friendly message
  const noPageRes = await runtime.syncCurrentBook();
  assert.equal(noPageRes, null);
  assert.ok(env.messages.some((m) => /Open a book page/i.test(m.msg)));

  // Unmatched page -> friendly message
  currentPage = { title: "Daily Scratchpad", name: "daily scratchpad", properties: {} };
  const noMatchRes = await runtime.syncCurrentBook();
  assert.equal(noMatchRes, null);
  assert.ok(env.messages.some((m) => /Could not find a matching book/i.test(m.msg)));

  // Matched by title -> syncs only Second Book
  currentPage = { title: "Second Book", name: "second book", properties: {} };
  const matchTitleRes = await runtime.syncCurrentBook();
  assert.equal(matchTitleRes.booksProcessed, 1);
  assert.equal(env.pages.has("second book"), true);
  assert.equal(env.pages.has("first book"), false);

  // Matched by ISBN -> syncs First Book
  currentPage = { title: "Alias Page", name: "alias page", properties: { ISBN: "978-0-14-312755-0" } };
  const matchIsbnRes = await runtime.syncCurrentBook();
  assert.equal(matchIsbnRes.booksProcessed, 1);
  assert.equal(matchIsbnRes.syncedBooks[0].title, "First Book");
  assert.equal(env.pages.has("first book"), true);

  runtime.clearTimers();
});

test("beforeunload disposes command palette disposers and calls adapter.onSettingsChanged", async () => {
  let cmdDisposed = 0;
  let adapterCleared = 0;
  let beforeUnloadFn = null;
  const remote = {
    id: "cleanup-remote",
    name: "CleanupRemote",
    kind: "remote",
    isConfigured: () => true,
    onSettingsChanged() {
      adapterCleared++;
    },
    async fetch() {
      return [];
    }
  };
  const env = createBaseMockLogseq();
  env.mockLogseq.App.registerCommandPalette = () => () => {
    cmdDisposed++;
  };
  env.mockLogseq.beforeunload = (fn) => {
    beforeUnloadFn = fn;
  };
  const runtime = createRuntime({
    logseq: env.mockLogseq,
    registry: createIsolatedRegistry([remote]),
    engine,
    ui
  });
  runtime.start();
  assert.equal(typeof beforeUnloadFn, "function");
  await beforeUnloadFn();
  assert.ok(cmdDisposed >= 4, `Expected >= 4 command disposers called, got ${cmdDisposed}`);
  assert.equal(adapterCleared, 1);
  runtime.clearTimers();
});

test("unified file selector updates guide and accept attribute and triggers unified picker", () => {
  const prevDoc = globalThis.document;
  const listeners = new Map();
  let unifiedClicked = 0;
  const guideEl = { textContent: "" };
  const unifiedInput = {
    accept: "",
    value: "stale",
    onchange: null,
    setAttribute(k, v) {
      if (k === "accept") this.accept = v;
    },
    click() {
      unifiedClicked++;
    }
  };
  const selectEl = {
    value: "kindle",
    addEventListener(ev, fn) {
      listeners.set(`select:${ev}`, fn);
    }
  };
  const importBtn = {
    addEventListener(ev, fn) {
      listeners.set(`btn:${ev}`, fn);
    }
  };
  const root = { innerHTML: "" };
  const styleEl = { id: "", textContent: "" };

  globalThis.document = {
    activeElement: null,
    head: { appendChild() {} },
    documentElement: { setAttribute() {} },
    getElementById(id) {
      if (id === "lrs-root") return root;
      if (id === "lrs-iframe-styles") return styleEl;
      if (id === "lrs-file-source-select") return selectEl;
      if (id === "lrs-import-file-btn") return importBtn;
      if (id === "lrs-import-guide") return guideEl;
      if (id === "lrs-file-input-unified") return unifiedInput;
      return null;
    },
    querySelectorAll: () => [],
    createElement: () => ({ id: "", textContent: "", setAttribute() {} }),
    addEventListener() {},
    removeEventListener() {}
  };

  try {
    const env = createBaseMockLogseq({ grimmoryEnabled: false });
    const runtime = createRuntime({ logseq: env.mockLogseq, registry, engine, ui });
    runtime.start();

    listeners.get("select:change")();
    assert.match(unifiedInput.accept, /\.txt/i);
    assert.ok(guideEl.textContent.length > 0);

    listeners.get("btn:click")();
    assert.equal(unifiedClicked, 1);
    assert.equal(unifiedInput.value, "");
    assert.equal(typeof unifiedInput.onchange, "function");

    runtime.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("DOM contract: ui.renderPanelHtml emits exact attributes/IDs read by index.js", () => {
  const html = ui.renderPanelHtml({
    busy: false,
    activeTab: "files",
    selectedServerId: "grimmory",
    autoSyncNotice: "Background auto-sync is on (every 30 min)",
    statusText: "Ready",
    skipDeletedEntries: true,
    remoteAdapters: [
      {
        id: "grimmory",
        name: "Grimmory",
        configured: false,
        shortDescription: "Self-hosted ebook server",
        authType: "login-refresh",
        connectionLabel: "",
        authStatusLabel: "Not connected",
        sessionExpired: false,
        hasCursor: false
      }
    ],
    fileAdapters: [
      { id: "kindle", name: "Kindle", fileAccept: ".txt", exportGuide: "Export My Clippings.txt" },
      { id: "readwise-csv", name: "CSV / Universal Export", fileAccept: ".csv", exportGuide: "Export CSV" }
    ],
    preview: {
      sourceType: "remote",
      sourceLabel: "Grimmory Server",
      graphName: "Demo",
      syncedBooks: [
        {
          externalBookId: "book-42",
          title: "Dune",
          added: 2,
          updated: 0,
          unchanged: 1,
          selected: true
        },
        {
          externalBookId: "book-43",
          title: "Foundation",
          added: 1,
          updated: 0,
          unchanged: 0,
          selected: true
        }
      ]
    }
  });

  assert.match(html, /class="lrs-preview-checkbox"[^>]*data-preview-book-id="book-42"/);
  assert.match(html, /class="lrs-preview-ignore-btn"[^>]*data-ignore-book-id="book-42"/);
  assert.match(html, /data-ignore-book-title="Dune"/);
  assert.match(html, /id="lrs-preview-select-all"/);
  assert.match(html, /id="lrs-preview-dismiss-btn"/);
  assert.match(html, /id="lrs-confirm-sync-btn"[^>]*>Sync 3 Notes \(2 Books\)</);
  assert.match(html, /id="lrs-file-input-unified"/);
  assert.match(html, /id="lrs-folder-input-unified"/);
  assert.match(html, /id="lrs-reset-tombstones-btn"/);
  assert.match(html, /class="lrs-preview-totals"/);
  assert.match(html, /Source: Grimmory Server/);
  assert.match(html, /Graph: Demo/);

  // Verify idle panel emits tabs, dropzone, folder button, and server picker
  const idleHtml = ui.renderPanelHtml({
    busy: false,
    activeTab: "files",
    selectedServerId: "grimmory",
    autoSyncNotice: "Background auto-sync is on (every 30 min)",
    statusText: "Ready",
    remoteAdapters: [
      {
        id: "grimmory",
        name: "Grimmory",
        configured: false,
        shortDescription: "Self-hosted ebook server"
      }
    ],
    fileAdapters: [
      { id: "kindle", name: "Kindle", fileAccept: ".txt", exportGuide: "Export My Clippings.txt" },
      { id: "readwise-csv", name: "CSV / Universal Export", fileAccept: ".csv", exportGuide: "Export CSV" }
    ]
  });
  assert.match(idleHtml, /id="lrs-tab-files"/);
  assert.match(idleHtml, /id="lrs-tab-server"/);
  assert.match(idleHtml, /id="lrs-dropzone"/);
  assert.match(idleHtml, /id="lrs-import-folder-btn"/);
  assert.match(idleHtml, /id="lrs-server-picker"/);
  assert.match(idleHtml, /id="lrs-server-picker-desc"/);
  assert.match(idleHtml, /Background auto-sync is on \(every 30 min\)/);
});

test("uiState.skipDeletedEntries toggles #lrs-reset-tombstones-btn on and off with settings", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { doc, root } = createMockDocument();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const env = createBaseMockLogseq({ skipDeletedEntries: false });
    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([]),
      engine,
      ui
    });
    runtime.start();
    assert.equal(root.innerHTML.includes('id="lrs-reset-tombstones-btn"'), false);

    env.mockLogseq.settings.skipDeletedEntries = true;
    env.triggerSettingsChanged();
    t.mock.timers.tick(600);
    await Promise.resolve();
    assert.equal(root.innerHTML.includes('id="lrs-reset-tombstones-btn"'), true);

    env.mockLogseq.settings.skipDeletedEntries = false;
    env.triggerSettingsChanged();
    t.mock.timers.tick(600);
    await Promise.resolve();
    assert.equal(root.innerHTML.includes('id="lrs-reset-tombstones-btn"'), false);
    runtime.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("selective sync leaves adapterCursors unchanged when a fetched book is unchecked", async () => {
  const store = new Map();
  const restoreLS = withMockLocalStorage(store);
  try {
    const remote = {
      id: "sel-cursor-remote",
      name: "SelCursorRemote",
      kind: "remote",
      isConfigured: () => true,
      async fetch() {
        return {
          payloads: [
            {
              book: model.normalizeBook({ sourceId: "sel-cursor-remote", externalBookId: "sc:1", title: "Book A" }),
              entries: [model.normalizeEntry({ sourceId: "sel-cursor-remote", syncId: "sc:H:1", text: "A" })]
            },
            {
              book: model.normalizeBook({ sourceId: "sel-cursor-remote", externalBookId: "sc:2", title: "Book B" }),
              entries: [model.normalizeEntry({ sourceId: "sel-cursor-remote", syncId: "sc:H:2", text: "B" })]
            }
          ],
          nextCursor: "2026-02-01T00:00:00.000Z"
        };
      }
    };

    const env = createBaseMockLogseq({}, { graphName: "SelCursorGraph" });
    const runtime = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([remote]),
      engine,
      ui
    });
    runtime.start();

    // Unchecked sc:1 -> cursor must NOT advance
    await runtime.runRemoteSync({ silent: false, selectedBookIds: ["sc:2"] });
    const afterPartial = JSON.parse(store.get("logseq-reading-sync:state:selcursorgraph"));
    assert.equal(afterPartial.adapterCursors["sel-cursor-remote"], undefined);
    assert.equal(env.pages.has("book b"), true);
    assert.equal(env.pages.has("book a"), false);

    // Ignoring sc:1 and selecting sc:2 -> all non-ignored books selected -> cursor advances
    runtime.ignoreBook("sc:1", "Book A");
    await runtime.runRemoteSync({ silent: false, selectedBookIds: ["sc:2"] });
    const afterIgnoredAllSelected = JSON.parse(store.get("logseq-reading-sync:state:selcursorgraph"));
    assert.equal(
      afterIgnoredAllSelected.adapterCursors["sel-cursor-remote"],
      "2026-02-01T00:00:00.000Z"
    );
    runtime.clearTimers();
  } finally {
    restoreLS();
  }
});

test("triggerFilePicker reuses #lrs-file-input-unified and routes selected Kindle file", async () => {
  const prevDoc = globalThis.document;
  const listeners = new Map();
  let unifiedClicked = 0;
  const guideEl = { textContent: "" };
  const sourceSelectEl = { value: "auto", addEventListener() {} };
  let capturedModel = null;
  const kindleText = [
    "Kindle Picker Book (K. Author)",
    "- Your Highlight on page 1 | Location 10-12 | Added on Monday, January 1, 2026 10:00:00 AM",
    "",
    "Picked via unified input.",
    "=========="
  ].join("\r\n");

  const unifiedInput = {
    accept: "",
    value: "old",
    files: [{ name: "My Clippings.txt", size: kindleText.length, text: async () => kindleText }],
    onchange: null,
    setAttribute(k, v) {
      if (k === "accept") this.accept = v;
    },
    click() {
      unifiedClicked++;
    }
  };
  const root = { innerHTML: "" };
  const styleEl = { id: "", textContent: "" };

  globalThis.document = {
    activeElement: null,
    head: { appendChild() {} },
    documentElement: { setAttribute() {} },
    getElementById(id) {
      if (id === "lrs-root") return root;
      if (id === "lrs-iframe-styles") return styleEl;
      if (id === "lrs-file-input-unified") return unifiedInput;
      if (id === "lrs-file-source-select") return sourceSelectEl;
      if (id === "lrs-import-guide") return guideEl;
      return null;
    },
    querySelectorAll: () => [],
    createElement: () => ({ id: "", textContent: "", setAttribute() {} }),
    addEventListener: (ev, fn) => listeners.set(ev, fn),
    removeEventListener() {}
  };

  try {
    const env = createBaseMockLogseq(
      { grimmoryEnabled: false },
      { onProvideModel: (m) => { capturedModel = m; } }
    );
    const runtime = createRuntime({ logseq: env.mockLogseq, registry, engine, ui });
    runtime.start();

    capturedModel.openFilePicker("kindle");
    assert.equal(unifiedClicked, 1);
    assert.equal(unifiedInput.accept, registry.getAdapter("kindle").fileAccept);
    assert.equal(sourceSelectEl.value, "kindle");
    assert.match(guideEl.textContent, /My Clippings\.txt/i);

    await unifiedInput.onchange();
    assert.ok(root.innerHTML.includes("Kindle Picker Book"));
    assert.ok(root.innerHTML.includes("Import 1 Note (1 Book)"));

    // Verify auto-detect guide copy matches src/ui.js verbatim
    capturedModel.openFilePicker("auto");
    assert.equal(
      guideEl.textContent,
      "Auto-detects files from Kindle, KOReader, Kobo, Readest, Moon+ Reader, Libby, and CSV spreadsheets. Pick one or more files to preview."
    );
    runtime.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("syncCurrentBook matches DB-namespaced reading-sync-id and gives clear feedback for ignored books", async () => {
  let currentPage = null;
  const remote = {
    id: "db-cur-remote",
    name: "DbCurRemote",
    kind: "remote",
    isConfigured: () => true,
    async fetch() {
      return [
        {
          book: model.normalizeBook({
            sourceId: "db-cur-remote",
            externalBookId: "db:42",
            title: "Original Remote Title",
            isbn: "9780441172719"
          }),
          entries: [model.normalizeEntry({ sourceId: "db-cur-remote", syncId: "db:H:1", text: "DB quote" })]
        }
      ];
    }
  };

  const env = createBaseMockLogseq();
  env.mockLogseq.Editor.getCurrentPage = async () => currentPage;
  const runtime = createRuntime({
    logseq: env.mockLogseq,
    registry: createIsolatedRegistry([remote]),
    engine,
    ui
  });
  runtime.start();

  // Matches DB-namespaced :plugin.property.logseq-reading-sync/reading-sync-id
  currentPage = {
    title: "Renamed Local Page",
    name: "renamed local page",
    properties: {
      ":plugin.property.logseq-reading-sync/reading-sync-id": { title: "db:42" }
    }
  };
  const matched = await runtime.syncCurrentBook();
  assert.equal(matched.booksProcessed, 1);
  assert.equal(matched.added, 1);
  assert.equal(matched.syncedBooks[0].title, "Original Remote Title");

  // Matches DB-namespaced ISBN property wrapped in array/object
  currentPage = {
    title: "Another Alias",
    name: "another alias",
    properties: {
      ":user.property/isbn": [{ "block/title": "978-0-441-17271-9" }]
    }
  };
  const matchedIsbn = await runtime.syncCurrentBook();
  assert.equal(matchedIsbn.booksProcessed, 1);

  // Ignored book gets friendly message instead of "0 added, 0 updated, 0 unchanged"
  env.messages.length = 0;
  runtime.ignoreBook("db:42", "Original Remote Title");
  const ignoredRes = await runtime.syncCurrentBook();
  assert.equal(ignoredRes.ignoredBooksCount, 1);
  assert.equal(ignoredRes.booksProcessed, 0);
  assert.ok(env.messages.some((m) => /Ignore list/i.test(m.msg)));
  assert.equal(env.messages.some((m) => /0 added, 0 updated, 0 unchanged/i.test(m.msg)), false);

  runtime.clearTimers();
});


test("two-tab state defaults based on configured remotes, persists in localStorage, and switches with Arrow keys", () => {
  const store = new Map();
  const restoreLS = withMockLocalStorage(store);
  const prevDoc = globalThis.document;
  const listeners = new Map();
  const focused = [];
  const root = { innerHTML: "" };
  const styleEl = { id: "", textContent: "" };

  const tabFiles = {
    id: "lrs-tab-files",
    addEventListener: (ev, fn) => listeners.set(`files:${ev}`, fn),
    focus: () => focused.push("lrs-tab-files")
  };
  const tabServer = {
    id: "lrs-tab-server",
    addEventListener: (ev, fn) => listeners.set(`server:${ev}`, fn),
    focus: () => focused.push("lrs-tab-server")
  };
  const syncBtn = {
    id: "lrs-sync-btn",
    focus: () => focused.push("lrs-sync-btn")
  };

  globalThis.document = {
    activeElement: null,
    head: { appendChild() {} },
    documentElement: { setAttribute() {} },
    getElementById(id) {
      if (id === "lrs-root") return root;
      if (id === "lrs-iframe-styles") return styleEl;
      if (id === "lrs-tab-files") return tabFiles;
      if (id === "lrs-tab-server") return tabServer;
      if (id === "lrs-sync-btn") return syncBtn;
      return null;
    },
    querySelectorAll: () => [],
    createElement: () => ({ id: "", textContent: "", setAttribute() {} }),
    addEventListener() {},
    removeEventListener() {}
  };

  try {
    // No remote configured -> defaults to "files"
    const env1 = createBaseMockLogseq({ grimmoryEnabled: false });
    const rt1 = createRuntime({
      logseq: env1.mockLogseq,
      registry: createIsolatedRegistry([]),
      engine,
      ui
    });
    rt1.start();
    assert.equal(store.get("logseq-reading-sync:ui:v1:activeTab"), undefined);
    rt1.openPanel();
    // focusPrimaryPanelControl MUST NOT focus #lrs-sync-btn
    assert.equal(focused[focused.length - 1], "lrs-tab-files");
    assert.equal(focused.includes("lrs-sync-btn"), false);

    // Click server tab -> persisted
    listeners.get("server:click")();
    assert.equal(store.get("logseq-reading-sync:ui:v1:activeTab"), "server");

    // ArrowLeft switches back to files tab and focuses it
    listeners.get("server:keydown")({ key: "ArrowLeft", preventDefault() {} });
    assert.equal(store.get("logseq-reading-sync:ui:v1:activeTab"), "files");
    assert.equal(focused[focused.length - 1], "lrs-tab-files");
    rt1.clearTimers();

    // Fresh runtime with configured remote and NO saved tab -> defaults to "server"
    store.clear();
    focused.length = 0;
    const configuredRemote = {
      id: "cfg-remote",
      name: "CfgRemote",
      kind: "remote",
      isConfigured: () => true,
      async fetch() { return []; }
    };
    const env2 = createBaseMockLogseq();
    const rt2 = createRuntime({
      logseq: env2.mockLogseq,
      registry: createIsolatedRegistry([configuredRemote]),
      engine,
      ui
    });
    rt2.start();
    rt2.openPanel();
    assert.equal(focused[focused.length - 1], "lrs-tab-server");
    assert.equal(focused.includes("lrs-sync-btn"), false);
    rt2.clearTimers();
  } finally {
    globalThis.document = prevDoc;
    restoreLS();
  }
});

test("Discard Preview clears pending payloads and shows calm status message; Select All toggles all books", async () => {
  const prevDoc = globalThis.document;
  const listeners = new Map();
  const root = { innerHTML: "" };
  const styleEl = { id: "", textContent: "" };
  const totalsEl = { textContent: "" };
  const confirmBtn = { disabled: false, textContent: "", addEventListener() {} };
  const selectAll = {
    checked: true,
    indeterminate: false,
    addEventListener: (ev, fn) => listeners.set(`all:${ev}`, fn)
  };
  const cbA = {
    checked: true,
    getAttribute: (k) => (k === "data-preview-book-id" ? "libby:book:b:1" : null),
    addEventListener: (ev, fn) => listeners.set(`cbA:${ev}`, fn)
  };
  const cbB = {
    checked: true,
    getAttribute: (k) => (k === "data-preview-book-id" ? "libby:book:b:2" : null),
    addEventListener: (ev, fn) => listeners.set(`cbB:${ev}`, fn)
  };
  const dismissBtn = {
    addEventListener: (ev, fn) => listeners.set(`dismiss:${ev}`, fn)
  };

  globalThis.document = {
    activeElement: null,
    head: { appendChild() {} },
    documentElement: { setAttribute() {} },
    getElementById(id) {
      if (id === "lrs-root") return root;
      if (id === "lrs-iframe-styles") return styleEl;
      if (id === "lrs-preview-dismiss-btn") return dismissBtn;
      if (id === "lrs-preview-select-all") return selectAll;
      if (id === "lrs-confirm-sync-btn") return confirmBtn;
      return null;
    },
    querySelector: (sel) => (sel === ".lrs-preview-totals" ? totalsEl : null),
    querySelectorAll: (sel) => (sel === ".lrs-preview-checkbox" ? [cbA, cbB] : []),
    createElement: () => ({ id: "", textContent: "", setAttribute() {} }),
    addEventListener() {},
    removeEventListener() {}
  };

  try {
    const env = createBaseMockLogseq({ grimmoryEnabled: false });
    const rt = createRuntime({ logseq: env.mockLogseq, registry, engine, ui });
    rt.start();

    const json1 = JSON.stringify({
      title: { text: "Book Alpha", titleId: "b:1" },
      highlights: [{ chapter: "Ch 1", quote: "Alpha quote" }]
    });
    const json2 = JSON.stringify({
      title: { text: "Book Beta", titleId: "b:2" },
      highlights: [{ chapter: "Ch 1", quote: "Beta quote" }]
    });
    await rt.importFilesWithAdapter(
      "libby",
      [
        { name: "alpha.json", size: json1.length, text: async () => json1 },
        { name: "beta.json", size: json2.length, text: async () => json2 }
      ],
      { dryRun: true }
    );

    // Uncheck Select All -> disables confirm button
    selectAll.checked = false;
    listeners.get("all:change")();
    assert.equal(cbA.checked, false);
    assert.equal(cbB.checked, false);
    assert.equal(confirmBtn.disabled, true);
    assert.equal(confirmBtn.textContent, "No books selected");

    // Re-check Select All -> enables confirm button with exact count label
    selectAll.checked = true;
    listeners.get("all:change")();
    assert.equal(cbA.checked, true);
    assert.equal(cbB.checked, true);
    assert.equal(confirmBtn.disabled, false);
    assert.equal(confirmBtn.textContent, "Import 2 Notes (2 Books)");

    // Click Discard Preview -> calm message, zero writes
    listeners.get("dismiss:click")();
    assert.ok(root.innerHTML.includes("Preview discarded — no changes were made to Logseq."));
    assert.equal(env.writeOps.length, 0);
    rt.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});


test("autoSyncNotice reflects startup and interval settings accurately", () => {
  assert.equal(computeAutoSyncNotice({ autoSyncOnStartup: false, autoSyncIntervalMinutes: 0 }), "");
  assert.equal(
    computeAutoSyncNotice({ autoSyncOnStartup: true, autoSyncIntervalMinutes: 0 }),
    "Startup auto-sync is on"
  );
  assert.equal(
    computeAutoSyncNotice({ autoSyncOnStartup: false, autoSyncIntervalMinutes: 30 }),
    "Background auto-sync is on (every 30 min)"
  );
  assert.equal(
    computeAutoSyncNotice({ autoSyncOnStartup: true, autoSyncIntervalMinutes: 60 }),
    "Background auto-sync is on (startup + every 60 min)"
  );
});

test("multi-server saveQuickSetup, signOutAdapter, SESSION_EXPIRED, and beforeunload memory wipe", async () => {
  const { doc, root } = createMockDocument();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const { store: authStore } = createMemoryAuthStore();
    let signOutCalled = 0;
    let expireNext = false;
    let beforeUnloadFn = null;
    const updatePatches = [];

    const kavitaMock = {
      id: "kavita",
      name: "Kavita",
      kind: "remote",
      authType: "api-token",
      shortDescription: "Kavita server",
      quickSetup: {
        title: "Connect Kavita",
        defaultKeepSignedIn: true,
        fields: [
          { id: "url", label: "URL", type: "url", required: true },
          { id: "apiKey", label: "API Key", type: "password", required: true, secret: true }
        ]
      },
      isConfigured: (s, session) => Boolean(s.kavitaUrl && session && session.apiKey),
      async signIn({ credentials }) {
        return { ok: true, session: { baseUrl: credentials.url, apiKey: credentials.apiKey } };
      },
      async signOut() {
        signOutCalled++;
      },
      async fetch({ session, onSessionUpdated }) {
        if (expireNext) {
          const err = new Error("Session expired.");
          err.code = "SESSION_EXPIRED";
          throw err;
        }
        assert.equal(session.apiKey, "kav-secret-key");
        onSessionUpdated({ refreshedAt: "2026-01-01" });
        return {
          payloads: [
            {
              book: model.normalizeBook({ sourceId: "kavita", externalBookId: "k:1", title: "Kavita Book" }),
              entries: [model.normalizeEntry({ sourceId: "kavita", syncId: "k:H:1", text: "Hi" })]
            }
          ],
          nextCursor: "2026-01-01T00:00:00.000Z"
        };
      }
    };

    const webdavMock = {
      id: "webdav",
      name: "WebDAV Folder",
      kind: "remote",
      authType: "webdav",
      shortDescription: "WebDAV sync",
      quickSetup: {
        title: "Connect WebDAV",
        defaultKeepSignedIn: false,
        fields: [
          { id: "url", label: "URL", type: "url", required: true },
          { id: "username", label: "Username", type: "text", required: true },
          { id: "password", label: "Password", type: "password", required: true, secret: true }
        ]
      },
      isConfigured: (s, session) => Boolean(s.webdavUrl && session && session.password),
      async signIn({ credentials }) {
        return {
          ok: true,
          session: { baseUrl: credentials.url, username: credentials.username, password: credentials.password }
        };
      },
      async fetch() { return []; }
    };

    const env = createBaseMockLogseq({ grimmoryEnabled: false, grimmoryPassword: "" });
    env.mockLogseq.updateSettings = async (patch) => {
      updatePatches.push(patch);
      env.mockLogseq.settings = { ...env.mockLogseq.settings, ...patch };
    };
    env.mockLogseq.beforeunload = (fn) => {
      beforeUnloadFn = fn;
    };

    const rt = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([kavitaMock, webdavMock]),
      engine,
      ui,
      authStore
    });
    rt.start();

    // Sign in to Kavita -> ONLY kavitaEnabled + kavitaUrl saved to Logseq settings, NO apiKey!
    await rt.saveQuickSetup("kavita", { url: "https://kavita.example.com", apiKey: "kav-secret-key" }, true);
    assert.deepEqual(updatePatches[0], { kavitaEnabled: true, kavitaUrl: "https://kavita.example.com" });
    assert.equal(authStore.getSession("kavita").apiKey, "kav-secret-key");
    assert.equal(authStore.hasPersistedSession("kavita"), true);

    // Sign in to WebDAV with keepSignedIn: false -> allows basic secret in memory ONLY
    await rt.saveQuickSetup(
      "webdav",
      { url: "https://dav.example.com/books", username: "u", password: "app-password" },
      false
    );
    assert.deepEqual(updatePatches[1], { webdavEnabled: true, webdavUrl: "https://dav.example.com/books" });
    assert.equal(authStore.getSession("webdav").password, "app-password");
    assert.equal(authStore.hasPersistedSession("webdav"), false);

    // Sync Kavita -> passes session & onSessionUpdated
    const res1 = await rt.runRemoteSync({ adapterId: "kavita", silent: false });
    assert.equal(res1.added, 1);
    assert.equal(authStore.getSession("kavita").refreshedAt, "2026-01-01");

    // Trigger SESSION_EXPIRED
    expireNext = true;
    await rt.runRemoteSync({ adapterId: "kavita", silent: false });
    assert.ok(root.innerHTML.includes("Session expired — sign in again"));

    // Sign out Kavita -> clears session & expired flag, calls signOut, shows friendly message
    await rt.signOutAdapter("kavita");
    assert.equal(signOutCalled, 1);
    assert.equal(authStore.getSession("kavita"), null);
    assert.ok(root.innerHTML.includes("Signed out of Kavita."));

    // Re-sign in to Kavita, then trigger beforeunload -> wipes RAM, keeps persisted session!
    await rt.saveQuickSetup("kavita", { url: "https://kavita.example.com", apiKey: "kav-secret-key" }, true);
    await beforeUnloadFn();
    assert.equal(authStore.hasPersistedSession("kavita"), true);
    assert.equal(authStore.hasPersistedSession("webdav"), false);
    assert.equal(authStore.getSession("webdav"), null);
    rt.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});


test("legacy grimmoryPassword auto-migrates to refresh-token session and scrubs settings", async () => {
  const { store: authStore } = createMemoryAuthStore();
  let signInArgs = null;
  const scrubPatches = [];

  const mockGrimmory = {
    id: "grimmory",
    name: "Grimmory",
    kind: "remote",
    authType: "login-refresh",
    isConfigured: (s, session) => Boolean(s.grimmoryUrl && session && session.refreshToken),
    async signIn(ctx) {
      signInArgs = { url: ctx.url, username: ctx.username, password: ctx.password };
      return {
        ok: true,
        session: {
          baseUrl: ctx.url,
          username: ctx.username,
          accessToken: "migrated-acc",
          refreshToken: "migrated-ref"
        }
      };
    },
    async fetch({ session }) {
      assert.equal(session.accessToken, "migrated-acc");
      return [];
    }
  };

  const env = createBaseMockLogseq({
    grimmoryUrl: "https://books.example.com",
    grimmoryUsername: "reader",
    grimmoryPassword: "legacy-plaintext-password"
  });
  env.mockLogseq.updateSettings = async (patch) => {
    scrubPatches.push(patch);
    env.mockLogseq.settings = { ...env.mockLogseq.settings, ...patch };
  };

  const rt = createRuntime({
    logseq: env.mockLogseq,
    registry: createIsolatedRegistry([mockGrimmory]),
    engine,
    ui,
    authStore
  });
  await rt.runRemoteSync({ silent: false });

  assert.deepEqual(signInArgs, {
    url: "https://books.example.com",
    username: "reader",
    password: "legacy-plaintext-password"
  });
  assert.equal(authStore.hasPersistedSession("grimmory"), true);
  assert.equal(authStore.getSession("grimmory").refreshToken, "migrated-ref");
  assert.equal(authStore.getSession("grimmory").password, undefined);
  assert.deepEqual(scrubPatches, [{ grimmoryPassword: "" }]);
  assert.equal(env.mockLogseq.settings.grimmoryPassword, "");
  rt.clearTimers();
});

test("folder noise filtering skips ebooks/media/system files and imports KOReader .lua sidecar", async () => {
  const sampleFiles = [
    { name: "Dune.epub", size: 28 * 1024 * 1024, text: async () => "" },
    { name: "cover.jpg", size: 1000, text: async () => "" },
    { name: ".DS_Store", size: 512, text: async () => "" },
    { name: "book.pdf", size: 40 * 1024 * 1024, text: async () => "" },
    { name: "metadata.epub.lua", size: 500, text: async () => "return {}" }
  ];
  const filtered = filterFolderFiles(sampleFiles);
  assert.equal(filtered.skippedCount, 4);
  assert.deepEqual(
    filtered.kept.map((f) => f.name),
    ["metadata.epub.lua"]
  );

  const luaText = `return {
    ["doc_props"] = {
      ["title"] = "Folder Sidecar Book",
      ["authors"] = "Frank Herbert",
    },
    ["annotations"] = {
      [1] = {
        ["chapter"] = "Chapter 1",
        ["text"] = "Fear is the mind-killer.",
        ["note"] = "Classic quote",
        ["datetime"] = "2026-01-02 12:00:00",
      },
    },
  }`;

  const env = createBaseMockLogseq({ grimmoryEnabled: false });
  const rt = createRuntime({ logseq: env.mockLogseq, registry, engine, ui });
  rt.start();

  const preview = await rt.handleFolderOrDropImport(
    [
      { name: "HugeBook.epub", size: 30 * 1024 * 1024, text: async () => { throw new Error("should not be read!"); } },
      { name: "cover.png", size: 1000, text: async () => { throw new Error("should not be read!"); } },
      { name: "metadata.epub.lua", webkitRelativePath: "Dune.sdr/metadata.epub.lua", size: luaText.length, text: async () => luaText }
    ],
    { fromFolder: true }
  );

  assert.equal(preview.skippedNoiseFiles, 2);
  assert.equal(preview.booksProcessed, 1);
  assert.equal(preview.added, 1);
  assert.equal(preview.errors.length, 0);
  rt.clearTimers();
});

test("Wave 4: #lrs-setup-keep-signed-in live toggle updates trust note, keepSignedIn state, and hasSavedPassword scoping", async () => {
  const prevDoc = globalThis.document;
  const listeners = new Map();
  const root = { innerHTML: "" };
  const styleEl = { id: "", textContent: "" };
  const trustNoteEl = { textContent: "" };
  const keepEl = {
    checked: true,
    addEventListener: (ev, fn) => listeners.set(`keep:${ev}`, fn)
  };
  const openSetupBtn = {
    textContent: "",
    getAttribute: (k) => (k === "data-setup-adapter-id" ? "readest" : null),
    setAttribute() {},
    addEventListener: (ev, fn) => listeners.set(`open:${ev}`, fn)
  };
  const pickerDescEl = { textContent: "" };
  const serverPicker = {
    value: "readest",
    addEventListener: (ev, fn) => listeners.set(`picker:${ev}`, fn)
  };

  globalThis.document = {
    activeElement: null,
    head: { appendChild() {} },
    documentElement: { setAttribute() {} },
    getElementById(id) {
      if (id === "lrs-root") return root;
      if (id === "lrs-iframe-styles") return styleEl;
      if (id === "lrs-setup-keep-signed-in") return keepEl;
      if (id === "lrs-setup-trust-note") return trustNoteEl;
      if (id === "lrs-open-setup-btn") return openSetupBtn;
      if (id === "lrs-server-picker") return serverPicker;
      if (id === "lrs-server-picker-desc") return pickerDescEl;
      return null;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ id: "", textContent: "", setAttribute() {} }),
    addEventListener() {},
    removeEventListener() {}
  };

  try {
    const customTrustNote = "Custom Readest local trust note.";
    const mockReadest = {
      id: "readest",
      kind: "remote",
      name: "Readest",
      shortDescription: "Readest cloud library",
      authType: "token",
      quickSetup: {
        title: "Readest Sign-In",
        defaultKeepSignedIn: true,
        trustNote: customTrustNote,
        fields: [{ id: "url", label: "Server URL", type: "url" }]
      },
      isConfigured: () => false,
      testConnection: async () => ({ ok: true }),
      fetch: async () => []
    };
    const mockGrimmory = {
      id: "grimmory",
      kind: "remote",
      name: "Grimmory",
      shortDescription: "Grimmory server",
      authType: "password",
      quickSetup: {
        title: "Grimmory Sign-In",
        defaultKeepSignedIn: true,
        fields: [{ id: "url", label: "Server URL", type: "url" }]
      },
      isConfigured: (settings) => Boolean(settings && settings.grimmoryPassword),
      testConnection: async () => ({ ok: true }),
      fetch: async () => []
    };

    const env = createBaseMockLogseq({
      grimmoryEnabled: false,
      grimmoryPassword: "legacy-only-for-grimmory"
    });
    const rt = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([mockReadest, mockGrimmory]),
      engine,
      ui
    });
    rt.start();
    rt.setActiveTab("server");

    // Server picker change uses "Connect <Name>" copy
    serverPicker.value = "readest";
    listeners.get("picker:change")();
    assert.equal(openSetupBtn.textContent, "Connect Readest");

    // Open Readest setup drawer -> grimmoryPassword must NOT leak into Readest hasSavedPassword
    listeners.get("open:click")();
    assert.match(root.innerHTML, /id="lrs-setup-keep-signed-in"/);
    assert.doesNotMatch(root.innerHTML, /Leave blank to keep saved login/);

    // Live toggle unchecked -> session-only note & state synced
    keepEl.checked = false;
    listeners.get("keep:change")();
    assert.equal(
      trustNoteEl.textContent,
      "Session-only: nothing is saved to disk. You'll sign in again after restarting Logseq."
    );

    // Re-rendering (via toggling tab away and back) reflects synced keepSignedIn=false
    rt.setActiveTab("files");
    rt.setActiveTab("server");
    assert.doesNotMatch(root.innerHTML, /id="lrs-setup-keep-signed-in"[^>]*checked/);
    assert.ok(
      root.innerHTML.includes(
        "Session-only: nothing is saved to disk. You&#39;ll sign in again after restarting Logseq."
      )
    );

    // Live toggle checked -> active adapter trustNote restored
    keepEl.checked = true;
    listeners.get("keep:change")();
    assert.equal(trustNoteEl.textContent, customTrustNote);

    // Legacy Grimmory auth status copy uses plain-English message
    assert.match(root.innerHTML, /Old saved login — will update automatically/);
    assert.doesNotMatch(root.innerHTML, /Legacy login \(will migrate\)/);

    rt.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});


test("Wave 4: dropzone toggles lrs-dropzone-active (not is-dragover)", async () => {
  const prevDoc = globalThis.document;
  const listeners = new Map();
  const root = { innerHTML: "" };
  const styleEl = { id: "", textContent: "" };
  const classes = new Set();
  const attrs = new Map();
  const dropzone = {
    classList: {
      toggle(cls, force) {
        if (force) classes.add(cls);
        else classes.delete(cls);
        return classes.has(cls);
      }
    },
    setAttribute(k, v) {
      attrs.set(k, v);
    },
    addEventListener(ev, fn) {
      listeners.set(ev, fn);
    }
  };

  globalThis.document = {
    activeElement: null,
    head: { appendChild() {} },
    documentElement: { setAttribute() {} },
    getElementById(id) {
      if (id === "lrs-root") return root;
      if (id === "lrs-iframe-styles") return styleEl;
      if (id === "lrs-dropzone") return dropzone;
      return null;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ id: "", textContent: "", setAttribute() {} }),
    addEventListener() {},
    removeEventListener() {}
  };

  try {
    const env = createBaseMockLogseq({ grimmoryEnabled: false });
    const rt = createRuntime({ logseq: env.mockLogseq, registry, engine, ui });
    rt.start();

    listeners.get("dragenter")({ preventDefault() {} });
    assert.equal(classes.has("lrs-dropzone-active"), true);
    assert.equal(classes.has("is-dragover"), false);
    assert.equal(attrs.get("data-dragover"), "true");

    listeners.get("dragleave")({ preventDefault() {} });
    assert.equal(classes.has("lrs-dropzone-active"), false);
    assert.equal(attrs.get("data-dragover"), "false");

    listeners.get("dragover")({ preventDefault() {} });
    assert.equal(classes.has("lrs-dropzone-active"), true);
    assert.equal(classes.has("is-dragover"), false);

    listeners.get("drop")({ preventDefault() {}, dataTransfer: { files: [] } });
    assert.equal(classes.has("lrs-dropzone-active"), false);
    assert.equal(attrs.get("data-dragover"), "false");

    rt.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});


test("Wave 4: updateConfirmButtonInPlace preserves formatPreviewImpactSummary and updates Select all (X of Y)", async () => {
  const prevDoc = globalThis.document;
  const listeners = new Map();
  const root = { innerHTML: "" };
  const styleEl = { id: "", textContent: "" };
  const totalsEl = { textContent: "" };
  const selectAllSpan = { textContent: "" };
  const confirmBtn = { disabled: false, textContent: "", addEventListener() {} };
  const selectAll = {
    checked: true,
    indeterminate: false,
    parentElement: {
      querySelector: (sel) => (sel === "span" ? selectAllSpan : null)
    },
    addEventListener: (ev, fn) => listeners.set(`all:${ev}`, fn)
  };
  const cbA = {
    checked: true,
    getAttribute: (k) => (k === "data-preview-book-id" ? "libby:book:b:1" : null),
    addEventListener: (ev, fn) => listeners.set(`cbA:${ev}`, fn)
  };
  const cbB = {
    checked: true,
    getAttribute: (k) => (k === "data-preview-book-id" ? "libby:book:b:2" : null),
    addEventListener: (ev, fn) => listeners.set(`cbB:${ev}`, fn)
  };

  globalThis.document = {
    activeElement: null,
    head: { appendChild() {} },
    documentElement: { setAttribute() {} },
    getElementById(id) {
      if (id === "lrs-root") return root;
      if (id === "lrs-iframe-styles") return styleEl;
      if (id === "lrs-preview-select-all") return selectAll;
      if (id === "lrs-confirm-sync-btn") return confirmBtn;
      return null;
    },
    querySelector: (sel) => {
      if (sel === ".lrs-preview-totals") return totalsEl;
      if (sel === ".lrs-preview-select-all-row span") return selectAllSpan;
      return null;
    },
    querySelectorAll: (sel) => (sel === ".lrs-preview-checkbox" ? [cbA, cbB] : []),
    createElement: () => ({ id: "", textContent: "", setAttribute() {} }),
    addEventListener() {},
    removeEventListener() {}
  };

  try {
    const env = createBaseMockLogseq({ grimmoryEnabled: false });
    const rt = createRuntime({ logseq: env.mockLogseq, registry, engine, ui });
    rt.start();

    // Verify formatStats uses "deleted notes skipped"
    assert.equal(
      rt.formatStats("Synced", { added: 1, updated: 0, unchanged: 2, skippedLocalEdit: 0, skippedDeleted: 3, errors: [] }),
      "Synced: 1 added, 0 updated, 2 unchanged, 3 deleted notes skipped"
    );

    const json1 = JSON.stringify({
      title: { text: "Book Alpha", titleId: "b:1" },
      highlights: [{ chapter: "Ch 1", quote: "Alpha quote" }]
    });
    const json2 = JSON.stringify({
      title: { text: "Book Beta", titleId: "b:2" },
      highlights: [{ chapter: "Ch 1", quote: "Beta quote" }]
    });
    await rt.importFilesWithAdapter(
      "libby",
      [
        { name: "alpha.json", size: json1.length, text: async () => json1 },
        { name: "beta.json", size: json2.length, text: async () => json2 }
      ],
      { dryRun: true }
    );

    // Uncheck one book -> partial selection, future-tense summary preserved
    cbA.checked = false;
    listeners.get("cbA:change")();
    assert.equal(selectAll.checked, false);
    assert.equal(selectAll.indeterminate, true);
    assert.equal(selectAllSpan.textContent, "Select all (1 of 2)");
    assert.equal(
      totalsEl.textContent,
      "Will create 1 new book page and add 1 note. · 1 of 2 books selected"
    );
    assert.equal(confirmBtn.textContent, "Import 1 Note (1 Book)");

    // Uncheck both -> empty selection label
    cbB.checked = false;
    listeners.get("cbB:change")();
    assert.equal(selectAll.checked, false);
    assert.equal(selectAll.indeterminate, false);
    assert.equal(selectAllSpan.textContent, "Select all (0 of 2)");
    assert.equal(
      totalsEl.textContent,
      "Select at least one book with changes to preview what will be written."
    );
    assert.equal(confirmBtn.disabled, true);

    // Re-check Select All -> back to 2 of 2
    selectAll.checked = true;
    listeners.get("all:change")();
    assert.equal(selectAll.checked, true);
    assert.equal(selectAll.indeterminate, false);
    assert.equal(selectAllSpan.textContent, "Select all (2 of 2)");
    assert.equal(totalsEl.textContent, "Will create 2 new book pages and add 2 notes.");
    assert.equal(confirmBtn.disabled, false);

    rt.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});


test("Wave 4: syncCurrentBook sets sessionExpiredMap on SESSION_EXPIRED and unconfigured remote errors use updated copy", async () => {
  const { doc, root } = createMockDocument();
  const prevDoc = globalThis.document;
  globalThis.document = doc;

  try {
    const { store: authStore } = createMemoryAuthStore();
    authStore.setSession("readest", { baseUrl: "https://readest.example.com", token: "expired-tok" }, { persist: false });

    const mockReadest = {
      id: "readest",
      kind: "remote",
      name: "Readest",
      shortDescription: "Readest cloud library",
      authType: "token",
      isConfigured: (_settings, session) => Boolean(session && session.token),
      testConnection: async () => ({ ok: true }),
      fetch: async () => {
        const err = new Error("Your Readest session expired. Please sign in again.");
        err.code = "SESSION_EXPIRED";
        throw err;
      }
    };

    const env = createBaseMockLogseq({ grimmoryEnabled: false });
    env.mockLogseq.Editor.getCurrentPage = async () => ({
      uuid: "p-1",
      name: "dune",
      originalName: "Dune",
      properties: {}
    });

    const rt = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([mockReadest]),
      engine,
      ui,
      authStore
    });
    rt.start();

    await rt.syncCurrentBook({ fromPanel: true });
    assert.match(root.innerHTML, /Session expired — sign in again/);

    // Also verify unconfigured remote copy in testRemoteConnection & runRemoteSync
    const envUnconfigured = createBaseMockLogseq({ grimmoryEnabled: false });
    const rtUnconfigured = createRuntime({
      logseq: envUnconfigured.mockLogseq,
      registry: createIsolatedRegistry([mockReadest]),
      engine,
      ui,
      authStore: createMemoryAuthStore().store
    });
    rtUnconfigured.start();

    await rtUnconfigured.testRemoteConnection({ fromPanel: true });
    assert.match(root.innerHTML, /Connect a library server on the Library Server tab first\./);

    root.innerHTML = "";
    await rtUnconfigured.runRemoteSync({ fromPanel: true });
    assert.match(root.innerHTML, /Connect a library server on the Library Server tab first\./);

    rt.clearTimers();
    rtUnconfigured.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("runRemoteSync preview forwards sampleNotes and adapterId so confirmPendingPreview syncs only that adapter", async () => {
  const { doc, root } = createMockDocument();
  const prevDoc = globalThis.document;
  globalThis.document = doc;

  try {
    const fetchCalls = [];
    const mockGrimmory = {
      id: "grimmory",
      kind: "remote",
      name: "Grimmory",
      shortDescription: "Grimmory library",
      isConfigured: () => true,
      testConnection: async () => ({ ok: true }),
      fetch: async () => {
        fetchCalls.push("grimmory");
        return [
          {
            book: model.normalizeBook({
              sourceId: "grimmory",
              externalBookId: "grimmory:book:42",
              title: "Meditations"
            }),
            entries: [
              model.normalizeEntry({
                sourceId: "grimmory",
                syncId: "grimmory:HIGHLIGHT:42",
                entryType: "HIGHLIGHT",
                text: "You have power over your mind.",
                note: "Stoic reminder"
              })
            ]
          }
        ];
      }
    };
    const mockOther = {
      id: "other-server",
      kind: "remote",
      name: "Other Server",
      shortDescription: "Second library server",
      isConfigured: () => true,
      testConnection: async () => ({ ok: true }),
      fetch: async () => {
        fetchCalls.push("other-server");
        return [
          {
            book: model.normalizeBook({
              sourceId: "other-server",
              externalBookId: "other:book:99",
              title: "Other Book"
            }),
            entries: [
              model.normalizeEntry({
                sourceId: "other-server",
                syncId: "other:HIGHLIGHT:99",
                entryType: "HIGHLIGHT",
                text: "Should not be fetched for Grimmory preview or confirm."
              })
            ]
          }
        ];
      }
    };

    const env = createBaseMockLogseq({ grimmoryEnabled: true });
    const rt = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([mockGrimmory, mockOther]),
      engine,
      ui
    });
    rt.start();

    const preview = await rt.runRemoteSync({ silent: false, dryRun: true, adapterId: "grimmory", fromPanel: true });
    assert.deepEqual(fetchCalls, ["grimmory"]);
    assert.equal(preview.added, 1);
    assert.equal(preview.sampleNotes.length, 1);
    assert.match(root.innerHTML, /lrs-preview-card/);
    assert.match(root.innerHTML, /Sample formatted notes/);
    assert.match(root.innerHTML, /You have power over your mind\./);
    assert.match(root.innerHTML, /Stoic reminder/);

    fetchCalls.length = 0;
    const committed = await rt.confirmPendingPreview({ fromPanel: true });
    assert.deepEqual(fetchCalls, ["grimmory"]);
    assert.equal(committed.added, 1);
    assert.doesNotMatch(root.innerHTML, /lrs-preview-card/);

    rt.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("runRemoteSync handles 200,000 syncedEntryIds without V8 spread RangeError", async () => {
  const store = new Map();
  const restoreLS = withMockLocalStorage(store);
  try {
    const bigIds = new Array(200000);
    for (let i = 0; i < bigIds.length; i++) {
      bigIds[i] = `big:H:${i}`;
    }
    const stubEngine = {
      ...engine,
      async syncPayloads() {
        return {
          booksProcessed: 1,
          added: 200000,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0,
          skippedDeleted: 0,
          syncedEntryIds: bigIds,
          syncedBooks: [{ title: "Big Book", pageName: "Big Book", added: 200000, updated: 0, unchanged: 0 }],
          sampleNotes: [],
          warnings: [],
          errors: []
        };
      }
    };
    const fakeRemote = {
      id: "big-remote",
      name: "BigRemote",
      kind: "remote",
      isConfigured: () => true,
      async fetch() {
        return [{ book: model.normalizeBook({ sourceId: "big-remote", externalBookId: "b:1", title: "Big Book" }), entries: [] }];
      }
    };

    const env = createBaseMockLogseq({ skipDeletedEntries: true }, { graphName: "BigGraph" });
    const rt = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([fakeRemote]),
      engine: stubEngine,
      ui
    });
    rt.start();

    const res = await rt.runRemoteSync({ silent: false });
    assert.equal(res.syncedEntryIds.length, 200000);
    assert.equal(MAX_TOMBSTONES, 100000);
    assert.ok(
      res.warnings.some((w) => /100,000/.test(w) && /dropped 100000/i.test(w)),
      "expected explicit eviction warning when tombstones exceed MAX_TOMBSTONES"
    );
    const savedTombs = JSON.parse(store.get(`${TOMBSTONES_KEY_PREFIX}biggraph`));
    assert.equal(savedTombs.length, MAX_TOMBSTONES);
    assert.equal(savedTombs[0], "big:H:100000");
    assert.equal(savedTombs[savedTombs.length - 1], "big:H:199999");

    rt.clearTimers();
  } finally {
    restoreLS();
  }
});

test("always-on tombstones record IDs even when skipDeletedEntries is false and migrate legacy state key", async () => {
  const store = new Map();
  store.set(
    "logseq-reading-sync:state:legacygraph",
    JSON.stringify({
      lastSyncedAt: "10:00",
      tombstoneSyncIds: ["legacy:H:1", "legacy:H:2"],
      adapterCursors: { r1: "cursor-1" }
    })
  );
  const restoreLS = withMockLocalStorage(store);
  try {
    const fakeRemote = {
      id: "r1",
      name: "LegacyRemote",
      kind: "remote",
      isConfigured: () => true,
      async fetch() {
        return [
          {
            book: model.normalizeBook({ sourceId: "r1", externalBookId: "l:1", title: "Legacy Book" }),
            entries: [model.normalizeEntry({ sourceId: "r1", syncId: "new:H:1", text: "Recorded while off" })]
          }
        ];
      }
    };

    const env = createBaseMockLogseq({ skipDeletedEntries: false }, { graphName: "LegacyGraph" });
    const rt = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([fakeRemote]),
      engine,
      ui
    });
    rt.start();
    // Wait for async refreshCurrentGraphName -> loadPersistedState migration
    await new Promise((r) => setImmediate(r));

    const migratedTombs = JSON.parse(store.get(`${TOMBSTONES_KEY_PREFIX}legacygraph`));
    assert.deepEqual(migratedTombs, ["legacy:H:1", "legacy:H:2"]);
    const cleanedState = JSON.parse(store.get("logseq-reading-sync:state:legacygraph"));
    assert.equal(cleanedState.tombstoneSyncIds, undefined);
    assert.deepEqual(cleanedState.adapterCursors, { r1: "cursor-1" });

    // Sync while skipDeletedEntries is false -> still records ID into tombstones!
    const first = await rt.runRemoteSync({ silent: false });
    assert.equal(first.added, 1);
    const updatedTombs = JSON.parse(store.get(`${TOMBSTONES_KEY_PREFIX}legacygraph`));
    assert.ok(updatedTombs.includes("new:H:1"));

    // User deletes block and later toggles skipDeletedEntries ON -> retroactively skipped!
    env.blocks.clear();
    env.mockLogseq.settings.skipDeletedEntries = true;
    const second = await rt.runRemoteSync({ silent: false });
    assert.equal(second.added, 0);
    assert.equal(second.skippedDeleted, 1);

    rt.clearTimers();
  } finally {
    restoreLS();
  }
});

test("localStorage quota failure surfaces deduped plain-English warning instead of swallowing silently", async () => {
  const { doc, root } = createMockDocument();
  const prevDoc = globalThis.document;
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const quotaStorage = {
    getItem: () => null,
    setItem: () => {
      const err = new Error("QuotaExceededError: storage full");
      err.name = "QuotaExceededError";
      throw err;
    },
    removeItem: () => {}
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: quotaStorage,
    configurable: true,
    writable: true
  });
  globalThis.document = doc;
  try {
    const fakeRemote = {
      id: "quota-remote",
      name: "QuotaRemote",
      kind: "remote",
      isConfigured: () => true,
      async fetch() {
        return [
          {
            book: model.normalizeBook({ sourceId: "quota-remote", externalBookId: "q:1", title: "Quota Book" }),
            entries: [model.normalizeEntry({ sourceId: "quota-remote", syncId: "q:H:1", text: "Test note" })]
          }
        ];
      }
    };
    const env = createBaseMockLogseq({ skipDeletedEntries: true }, { graphName: "QuotaGraph" });
    const rt = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([fakeRemote]),
      engine,
      ui
    });
    rt.start();

    const res = await rt.runRemoteSync({ silent: false });
    const quotaWarnings = res.warnings.filter((w) => /Browser storage is full/i.test(w));
    assert.ok(quotaWarnings.length >= 1, "expected plain-English storage-full warning");
    assert.equal(
      quotaWarnings.length,
      new Set(quotaWarnings).size,
      "storage warnings must be deduplicated"
    );
    assert.match(root.innerHTML, /Browser storage is full/i);
    rt.clearTimers();
  } finally {
    globalThis.document = prevDoc;
    if (prevDesc) {
      Object.defineProperty(globalThis, "localStorage", prevDesc);
    } else {
      delete globalThis.localStorage;
    }
  }
});

test("AUTO_DETECT_ORDER places generic-json before readwise-csv and grimmoryEnabled defaults to false", () => {
  const genericIdx = AUTO_DETECT_ORDER.indexOf("generic-json");
  const csvIdx = AUTO_DETECT_ORDER.indexOf("readwise-csv");
  assert.ok(genericIdx >= 0 && csvIdx > genericIdx);
  const fullSchema = buildSettingsSchema(registry);
  const grimmoryEnabled = fullSchema.find((s) => s.key === "grimmoryEnabled");
  assert.ok(grimmoryEnabled);
  assert.equal(grimmoryEnabled.default, false);
});

test("prefetchedState is cached on Preview, reused on Confirm, and invalidated on settings change", async () => {
  const sentinelPrefetch = { isDbGraph: false, marker: "reused-prefetch-token" };
  const receivedPrefetches = [];
  const stubEngine = {
    ...engine,
    async syncPayloads(_api, _payloads, _settings, opts) {
      receivedPrefetches.push(opts && opts.prefetchedState ? opts.prefetchedState : null);
      if (opts && opts.dryRun) {
        return {
          booksProcessed: 1,
          added: 1,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0,
          skippedDeleted: 0,
          syncedEntryIds: [],
          syncedBooks: [{ externalBookId: "p:1", title: "Cache Book", pageName: "Cache Book", added: 1, updated: 0, unchanged: 0 }],
          sampleNotes: [],
          prefetchedState: sentinelPrefetch,
          warnings: [],
          errors: []
        };
      }
      return {
        booksProcessed: 1,
        added: 1,
        updated: 0,
        unchanged: 0,
        skippedLocalEdit: 0,
        skippedDeleted: 0,
        syncedEntryIds: ["p:H:1"],
        createdBlocks: [{ bookTitle: "Cache Book", pageName: "Cache Book", uuid: "u1", syncId: "p:H:1", entryType: "HIGHLIGHT" }],
        createdBlocksTotal: 1,
        syncedBooks: [{ externalBookId: "p:1", title: "Cache Book", pageName: "Cache Book", added: 1, updated: 0, unchanged: 0 }],
        sampleNotes: [],
        warnings: [],
        errors: []
      };
    }
  };
  const fakeRemote = {
    id: "cache-remote",
    name: "CacheRemote",
    kind: "remote",
    isConfigured: () => true,
    async fetch() {
      return [
        {
          book: model.normalizeBook({ sourceId: "cache-remote", externalBookId: "p:1", title: "Cache Book" }),
          entries: [model.normalizeEntry({ sourceId: "cache-remote", syncId: "p:H:1", text: "Hello" })]
        }
      ];
    }
  };
  const env = createBaseMockLogseq();
  const rt = createRuntime({
    logseq: env.mockLogseq,
    registry: createIsolatedRegistry([fakeRemote]),
    engine: stubEngine,
    ui
  });
  rt.start();

  // Preview -> Confirm reuses prefetchedState
  await rt.runRemoteSync({ silent: false, dryRun: true, adapterId: "cache-remote" });
  await rt.confirmPendingPreview();
  assert.equal(receivedPrefetches[0], null);
  assert.equal(receivedPrefetches[1], sentinelPrefetch);

  // Preview -> settings changed -> Confirm does NOT reuse stale prefetchedState
  await rt.runRemoteSync({ silent: false, dryRun: true, adapterId: "cache-remote" });
  env.mockLogseq.settings.entryLayout = "flat";
  env.triggerSettingsChanged();
  await rt.confirmPendingPreview();
  assert.equal(receivedPrefetches[3], null);

  rt.clearTimers();
});

test("envelope MAX_PAGES warnings are forwarded and history manifest records createdBlocks", async () => {
  const { doc, root } = createMockDocument();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const fakeRemote = {
      id: "warn-remote",
      name: "WarnRemote",
      kind: "remote",
      stability: "beta",
      apiVersionTested: "v1.2",
      lastVerified: "2026-12-26",
      isConfigured: () => true,
      async fetch() {
        return {
          payloads: [
            {
              book: model.normalizeBook({ sourceId: "warn-remote", externalBookId: "w:1", title: "Book A" }),
              entries: [model.normalizeEntry({ sourceId: "warn-remote", syncId: "w:H:1", text: "One" })]
            },
            {
              book: model.normalizeBook({ sourceId: "warn-remote", externalBookId: "w:2", title: "Book B" }),
              entries: [
                model.normalizeEntry({ sourceId: "warn-remote", syncId: "w:H:2", text: "Two" }),
                model.normalizeEntry({ sourceId: "warn-remote", syncId: "w:H:3", text: "Three" })
              ]
            }
          ],
          warnings: ["Reached the 500-page safety limit; results may be truncated."]
        };
      }
    };
    const env = createBaseMockLogseq();
    const rt = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([fakeRemote]),
      engine,
      ui
    });
    rt.start();

    const res = await rt.runRemoteSync({ silent: false });
    assert.ok(res.warnings.some((w) => /500-page safety limit/.test(w)));
    assert.match(root.innerHTML, /500-page safety limit/);
    assert.match(root.innerHTML, /3 blocks added across 2 books/);
    assert.match(root.innerHTML, /lrs-stability-pill-beta/);
    assert.match(root.innerHTML, /API tested: v1\.2/);

    rt.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("copyStarterQueries command registers, copies queries, and falls back when clipboard is unavailable", async () => {
  const commands = new Map();
  const env = createBaseMockLogseq();
  env.mockLogseq.App.registerCommandPalette = (opts, fn) => {
    commands.set(opts.key, { opts, fn });
  };

  let copiedText = "";
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    value: {
      clipboard: {
        async writeText(text) {
          copiedText = text;
        }
      }
    },
    configurable: true,
    writable: true
  });

  try {
    const rt = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([]),
      engine,
      ui
    });
    rt.start();

    assert.ok(commands.has("reading-sync-starter-queries"));
    assert.equal(
      commands.get("reading-sync-starter-queries").opts.label,
      "Reading Sync: Copy Starter Queries"
    );

    const okRes = await rt.copyStarterQueries();
    assert.equal(okRes.copied, true);
    assert.equal(copiedText, STARTER_QUERIES);
    assert.match(copiedText, /BEGIN_QUERY/);
    assert.match(copiedText, /page-tags #Book/);

    // Fallback when clipboard unavailable
    Object.defineProperty(globalThis, "navigator", {
      value: {},
      configurable: true,
      writable: true
    });
    const fallbackRes = await rt.copyStarterQueries();
    assert.equal(fallbackRes.copied, false);
    assert.ok(env.messages.some((m) => /Clipboard unavailable/i.test(m.msg)));

    rt.clearTimers();
  } finally {
    if (prevNavDesc) {
      Object.defineProperty(globalThis, "navigator", prevNavDesc);
    } else {
      delete globalThis.navigator;
    }
  }
});

test("auto-sync applies exponential failure backoff (1, 2, 4...) and resets on success", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

  let fetchCalls = 0;
  let shouldFail = true;
  const fakeRemote = {
    id: "backoff-remote",
    name: "BackoffRemote",
    kind: "remote",
    isConfigured: () => true,
    async fetch() {
      fetchCalls++;
      if (shouldFail) {
        throw new Error("Temporary server error");
      }
      return [];
    }
  };

  const env = createBaseMockLogseq({ autoSyncOnStartup: false, autoSyncIntervalMinutes: 1 });
  const rt = createRuntime({
    logseq: env.mockLogseq,
    registry: createIsolatedRegistry([fakeRemote]),
    engine,
    ui
  });
  rt.start();

  // Tick 1: runs (fails #1 -> skip next 1 tick)
  t.mock.timers.tick(60000);
  await new Promise((r) => setImmediate(r));
  assert.equal(fetchCalls, 1);

  // Tick 2: skipped due to backoff
  t.mock.timers.tick(60000);
  await new Promise((r) => setImmediate(r));
  assert.equal(fetchCalls, 1);

  // Tick 3: runs (fails #2 -> skip next 2 ticks)
  t.mock.timers.tick(60000);
  await new Promise((r) => setImmediate(r));
  assert.equal(fetchCalls, 2);

  // Ticks 4 & 5: skipped
  t.mock.timers.tick(60000);
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(60000);
  await new Promise((r) => setImmediate(r));
  assert.equal(fetchCalls, 2);

  // Tick 6: runs and succeeds -> resets backoff
  shouldFail = false;
  t.mock.timers.tick(60000);
  await new Promise((r) => setImmediate(r));
  assert.equal(fetchCalls, 3);

  // Tick 7: runs immediately (no skip)
  t.mock.timers.tick(60000);
  await new Promise((r) => setImmediate(r));
  assert.equal(fetchCalls, 4);

  rt.clearTimers();
});

test("safeLogError redacts secrets before passing errors to console.error", async () => {
  const logged = [];
  const origError = console.error;
  console.error = (...args) => logged.push(args.map(String).join(" "));
  const prevDoc = globalThis.document;
  const listeners = new Map();
  const root = { innerHTML: "" };
  const btn = {
    getAttribute: (k) => (k === "data-signout-adapter-id" ? "secret-remote" : null),
    addEventListener: (ev, fn) => listeners.set(ev, fn)
  };
  globalThis.document = {
    activeElement: null,
    head: { appendChild() {} },
    documentElement: { setAttribute() {} },
    getElementById: (id) => (id === "lrs-root" ? root : null),
    querySelectorAll: (sel) => (sel === "[data-signout-adapter-id]" ? [btn] : []),
    createElement: () => ({ id: "", textContent: "" }),
    addEventListener() {},
    removeEventListener() {}
  };
  try {
    const fakeRemote = {
      id: "secret-remote",
      name: "SecretRemote",
      kind: "remote",
      isConfigured: () => true,
      async fetch() {
        return [];
      }
    };
    const env = createBaseMockLogseq();
    const rt = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([fakeRemote]),
      engine,
      ui,
      authStore: {
        getSession: () => null,
        clearSession: () => {
          throw new Error("Bearer super-secret-jwt-value failed");
        }
      }
    });
    // Ensure clearSession error doesn't leak — test direct rejection via navigateToBookPage
    env.mockLogseq.App.pushState = async () => {
      throw new Error("Authorization: Bearer sk_live_topsecret123 failed");
    };
    rt.start();
    await rt.navigateToBookPage("TestBook");
    assert.ok(logged.length >= 1);
    assert.equal(logged.some((line) => line.includes("sk_live_topsecret123")), false);
    assert.ok(logged.some((line) => line.includes("[REDACTED]")));
    rt.clearTimers();
  } finally {
    console.error = origError;
    globalThis.document = prevDoc;
  }
});

test("#lrs-preview-filter filters preview items by data-book-title without losing checkbox state", async () => {
  const listeners = new Map();
  const checkboxA = { checked: true };
  const checkboxB = { checked: false };
  const itemA = {
    hidden: false,
    style: { display: "" },
    getAttribute: (k) => (k === "data-book-title" ? "alpha guide" : null)
  };
  const itemB = {
    hidden: false,
    style: { display: "" },
    getAttribute: (k) => (k === "data-book-title" ? "beta handbook" : null)
  };
  const filterInput = {
    value: "",
    addEventListener: (ev, fn) => listeners.set(ev, fn)
  };
  const root = { innerHTML: "" };
  const prevDoc = globalThis.document;
  globalThis.document = {
    activeElement: null,
    head: { appendChild() {} },
    documentElement: { setAttribute() {} },
    getElementById: (id) => {
      if (id === "lrs-root") return root;
      if (id === "lrs-preview-filter") return filterInput;
      return null;
    },
    querySelectorAll: (sel) => (sel === ".lrs-preview-item" ? [itemA, itemB] : []),
    createElement: () => ({ id: "", textContent: "" }),
    addEventListener() {},
    removeEventListener() {}
  };
  try {
    const env = createBaseMockLogseq();
    const rt = createRuntime({
      logseq: env.mockLogseq,
      registry: createIsolatedRegistry([]),
      engine,
      ui
    });
    rt.start();

    assert.ok(listeners.has("input"));
    filterInput.value = "ALPHA";
    listeners.get("input")();
    assert.equal(itemA.hidden, false);
    assert.equal(itemA.style.display, "");
    assert.equal(itemB.hidden, true);
    assert.equal(itemB.style.display, "none");
    assert.equal(checkboxA.checked, true);
    assert.equal(checkboxB.checked, false);

    filterInput.value = "";
    listeners.get("input")();
    assert.equal(itemA.hidden, false);
    assert.equal(itemB.hidden, false);
    assert.equal(checkboxA.checked, true);
    assert.equal(checkboxB.checked, false);

    rt.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("STARTER_QUERIES uses valid reading-sync-role filter and nil-safe processed? default", () => {
  const constantsSrc = fs.readFileSync(
    path.join(ROOT, "src", "runtime", "constants.js"),
    "utf8"
  );
  for (const text of [STARTER_QUERIES, constantsSrc]) {
    assert.equal(text.includes('(= ?role "entry")'), false);
    assert.ok(text.includes('(not= ?role "synced-child")'));
    assert.ok(text.includes("(get ?p :processed? false)"));
  }
});

test("preview filter preserves query across Ignore re-render and Select All toggles only visible books", async () => {
  const listeners = new Map();
  const root = { id: "lrs-root", innerHTML: "" };
  const makeControl = (id, attrs = {}) => ({
    id,
    value: "",
    checked: false,
    indeterminate: false,
    disabled: false,
    textContent: "",
    hidden: false,
    style: {},
    parentElement: null,
    getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null),
    setAttribute: (k, v) => { attrs[k] = v; },
    addEventListener: (ev, fn) => listeners.set(`${id}:${ev}`, fn),
    removeEventListener() {},
    focus() {}
  });
  const filterInput = makeControl("lrs-preview-filter");
  const selectAll = makeControl("lrs-preview-select-all");
  const confirmBtn = makeControl("lrs-confirm-sync-btn");
  const totalsEl = makeControl("totals");
  const cbAlpha = makeControl("cb-alpha", { "data-preview-book-id": "libby:book:b:1" });
  const cbBeta = makeControl("cb-beta", { "data-preview-book-id": "libby:book:b:2" });
  cbAlpha.checked = true;
  cbBeta.checked = true;
  const itemAlpha = makeControl("item-alpha", { "data-book-title": "alpha book" });
  const itemBeta = makeControl("item-beta", { "data-book-title": "beta book" });
  const ignoreAlpha = makeControl("ignore-alpha", { "data-ignore-book-id": "libby:book:b:1", "data-ignore-book-title": "Alpha Book" });

  const prevDoc = globalThis.document;
  globalThis.document = {
    body: { appendChild() {} },
    head: { appendChild() {} },
    documentElement: { setAttribute() {} },
    getElementById: (id) => {
      if (id === "lrs-root") return root;
      if (id === "lrs-preview-filter") return filterInput;
      if (id === "lrs-preview-select-all") return selectAll;
      if (id === "lrs-confirm-sync-btn") return confirmBtn;
      return null;
    },
    querySelector: (sel) => (sel === ".lrs-preview-totals" ? totalsEl : null),
    querySelectorAll: (sel) => {
      if (sel === ".lrs-preview-item") return [itemAlpha, itemBeta];
      if (sel === ".lrs-preview-checkbox") return [cbAlpha, cbBeta];
      if (sel === ".lrs-preview-ignore-btn") return [ignoreAlpha];
      return [];
    },
    createElement: () => ({ id: "", textContent: "", setAttribute() {} }),
    addEventListener() {},
    removeEventListener() {}
  };

  try {
    const env = createBaseMockLogseq({ grimmoryEnabled: false });
    const rt = createRuntime({
      logseq: env.mockLogseq,
      registry,
      engine,
      ui
    });
    rt.start();

    const makeLibby = (id, title, quote) =>
      JSON.stringify({
        title: { text: title, titleId: id },
        highlights: [{ chapter: "Ch 1", quote }]
      });
    const j1 = makeLibby("b:1", "Alpha Book", "Alpha quote");
    const j2 = makeLibby("b:2", "Beta Book", "Beta quote");
    const j3 = makeLibby("b:3", "Gamma Book", "Gamma quote");
    const j4 = makeLibby("b:4", "Delta Book", "Delta quote");
    const j5 = makeLibby("b:5", "Epsilon Book", "Epsilon quote");

    await rt.importFilesWithAdapter(
      "libby",
      [
        { name: "a.json", size: j1.length, text: async () => j1 },
        { name: "b.json", size: j2.length, text: async () => j2 },
        { name: "c.json", size: j3.length, text: async () => j3 },
        { name: "d.json", size: j4.length, text: async () => j4 },
        { name: "e.json", size: j5.length, text: async () => j5 }
      ],
      { dryRun: true }
    );

    // Filter to "alpha" and uncheck via Select All -> ONLY Alpha is unchecked
    filterInput.value = "alpha";
    listeners.get("lrs-preview-filter:input")();
    assert.equal(itemAlpha.hidden, false);
    assert.equal(itemBeta.hidden, true);

    selectAll.checked = false;
    listeners.get("lrs-preview-select-all:change")();
    assert.equal(cbAlpha.checked, false);
    assert.equal(cbBeta.checked, true);

    // Click Ignore on Alpha -> re-render preserves filter value in HTML
    listeners.get("ignore-alpha:click")();
    assert.ok(root.innerHTML.includes('id="lrs-preview-filter"'));
    assert.ok(root.innerHTML.includes('value="alpha"'));

    rt.clearTimers();
  } finally {
    globalThis.document = prevDoc;
  }
});
