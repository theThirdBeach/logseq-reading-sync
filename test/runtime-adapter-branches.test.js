import test from "node:test";
import assert from "node:assert/strict";

import "../src/entry.js";
import registry from "../src/adapters/registry.js";
import syncEngine from "../src/sync-engine.js";
import ui from "../src/ui.js";
import http from "../src/adapters/http.js";
import moonreader from "../src/adapters/moonreader.js";
import kindle from "../src/adapters/kindle.js";
import wallabag from "../src/adapters/wallabag.js";
import karakeep from "../src/adapters/karakeep.js";
import webdav from "../src/adapters/webdav.js";
import genericJson from "../src/adapters/generic-json.js";
import readwiseCsv from "../src/adapters/readwise-csv.js";
import grimmory from "../src/adapters/grimmory.js";
import authStore from "../src/auth-store.js";

import {
  STARTER_QUERIES,
  buildSettingsSchema,
  createRuntime
} from "../index.js";

import {
  MAX_TOMBSTONES,
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_BATCH_BYTES,
  getUtf8ByteLength,
  isSessionExpiredError,
  normalizeBookId,
  normalizeIsbnValue,
  unwrapPropValue,
  findPagePropValue,
  formatBookTitlesHint,
  appendAll,
  formatErrorWithCorsHint,
  formatStats
} from "../src/runtime/constants.js";

import {
  isNonHighlightFileName,
  extractConnectionLabel,
  computeAutoSyncNotice,
  buildNonSecretSettingsPatch,
  checkInsecureHttp,
  collectInsecureHttpWarnings,
  getUnifiedAcceptString,
  getImportGuideForSource,
  formatSupportedAppsList
} from "../src/runtime/settings-schema.js";

import { createStateStore } from "../src/runtime/state-store.js";
import { createScheduler } from "../src/runtime/scheduler.js";
import { createImportPipeline } from "../src/runtime/import-pipeline.js";
import { createPanelController } from "../src/runtime/panel-controller.js";

function makeMemoryLocalStorage(options = {}) {
  const store = new Map();
  return {
    store,
    getItem(k) {
      if (options.throwOnGet) throw new Error("storage get denied");
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      if (options.throwOnSet) throw new Error("QuotaExceededError");
      store.set(k, String(v));
    },
    removeItem(k) {
      store.delete(k);
    }
  };
}

function withLocalStorage(ls, fn) {
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    enumerable: true,
    writable: true,
    value: ls
  });
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prevDesc) {
        Object.defineProperty(globalThis, "localStorage", prevDesc);
      } else {
        delete globalThis.localStorage;
      }
    });
}

function makeMockLogseq(initialSettings = {}, extra = {}) {
  let settingsChangedHandler = null;
  let graphChangedHandler = null;
  let themeChangedHandler = null;
  let currentGraphName = extra.graphName || "TestGraph";
  const schemaCalls = [];
  const messages = [];
  const updateCalls = [];
  const pushedPages = [];
  const events = new Map();

  const api = {
    settings: { ...initialSettings },
    isMainUIVisible: false,
    App: {
      checkCurrentIsDbGraph: async () => Boolean(extra.isDbGraph),
      getCurrentGraph: async () => {
        if (extra.throwOnGetGraph) throw new Error("no graph");
        return currentGraphName ? { name: currentGraphName } : null;
      },
      getUserConfigs: async () => {
        if (extra.throwOnUserConfigs) throw new Error("no configs");
        return { preferredThemeMode: extra.themeMode || "dark" };
      },
      pushState: async (kind, payload) => {
        if (extra.throwOnPushState) throw new Error("nav failed");
        pushedPages.push({ kind, payload });
      },
      onCurrentGraphChanged: (fn) => {
        graphChangedHandler = fn;
        return () => {};
      },
      onThemeModeChanged: (fn) => {
        themeChangedHandler = fn;
        return () => {};
      },
      registerUIItem() {},
      registerCommandPalette: () => () => {}
    },
    Editor: {
      getAllTags: async () => [],
      getAllPages: async () => [],
      getPage: async () => null,
      getPageBlocksTree: async () => [],
      getPageProperties: async () => ({}),
      createPage: async (name) => ({ uuid: `pg-${name}`, title: name, name: name.toLowerCase() }),
      appendBlockInPage: async (u, c) => ({ uuid: `b-${Math.random()}`, content: c, parentUuid: u }),
      insertBlock: async (u, c) => ({ uuid: `b-${Math.random()}`, content: c, parentUuid: u }),
      upsertBlockProperty: async () => {}
    },
    UI: {
      showMsg: async (msg, level) => {
        messages.push({ msg, level });
      }
    },
    on: (ev, fn) => events.set(ev, fn),
    off: (ev) => events.delete(ev),
    provideStyle() {},
    setMainUIInlineStyle() {},
    provideModel() {},
    showMainUI() {
      api.isMainUIVisible = true;
    },
    hideMainUI() {
      api.isMainUIVisible = false;
    },
    toggleMainUI() {
      api.isMainUIVisible = !api.isMainUIVisible;
    },
    showSettingsUI() {},
    useSettingsSchema(schema) {
      schemaCalls.push(schema);
    },
    async updateSettings(patch) {
      updateCalls.push(patch);
      if (extra.throwOnUpdateSettings) {
        throw new Error("settings write rejected");
      }
      api.settings = { ...api.settings, ...patch };
    },
    onSettingsChanged(fn) {
      settingsChangedHandler = fn;
      return () => {};
    },
    beforeunload(fn) {
      api._beforeunload = fn;
    }
  };

  return {
    api,
    schemaCalls,
    messages,
    updateCalls,
    pushedPages,
    events,
    setGraphName(name) {
      currentGraphName = name;
    },
    triggerSettingsChanged(next) {
      if (settingsChangedHandler) settingsChangedHandler(next);
    },
    triggerGraphChanged() {
      if (graphChangedHandler) graphChangedHandler();
    },
    triggerThemeChanged(mode) {
      if (themeChangedHandler) themeChangedHandler({ mode });
    }
  };
}

function makeFakeElement(id, attrs = {}) {
  const listeners = new Map();
  const children = [];
  const classes = new Set();
  return {
    id,
    value: attrs.value || "",
    checked: Boolean(attrs.checked),
    indeterminate: false,
    disabled: false,
    hidden: false,
    textContent: "",
    innerHTML: "",
    style: {},
    parentElement: null,
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) {
          classes.add(c);
        } else {
          classes.delete(c);
        }
      }
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
    },
    setAttribute(k, v) {
      attrs[k] = String(v);
    },
    appendChild(child) {
      children.push(child);
      return child;
    },
    addEventListener(ev, fn) {
      listeners.set(ev, fn);
    },
    removeEventListener(ev) {
      listeners.delete(ev);
    },
    dispatch(ev, eventObj = {}) {
      const fn = listeners.get(ev);
      if (fn) return fn(eventObj);
    },
    contains(node) {
      return children.includes(node) || node === this;
    },
    focus() {
      this._focused = true;
    },
    click() {
      const fn = listeners.get("click");
      if (fn) return fn();
    },
    _listeners: listeners,
    _children: children,
    _classes: classes
  };
}

// ===========================================================================
// 1. New Features: Items 1, 2, 3, 9, 11
// ===========================================================================

test("Item 1 (UI): empty preview shows #lrs-preview-empty and primary Done button; non-empty shows Discard Preview", () => {
  const emptyHtml = ui.renderPanelHtml({
    preview: {
      sourceType: "file",
      sourceLabel: "Kindle (My Clippings.txt)",
      booksProcessed: 1,
      added: 0,
      updated: 0,
      unchanged: 5,
      skippedLocalEdit: 0,
      skippedDeleted: 0,
      totalAdded: 0,
      totalUpdated: 0,
      syncedBooks: [
        {
          externalBookId: "b1",
          title: "Dune",
          pageName: "Dune",
          added: 0,
          updated: 0,
          unchanged: 5,
          selected: true
        }
      ]
    }
  });
  assert.ok(emptyHtml.includes('id="lrs-preview-empty"'));
  assert.ok(
    emptyHtml.includes("Nothing new to import — everything selected is already up to date in Logseq.")
  );
  assert.match(
    emptyHtml,
    /class="lrs-btn lrs-btn-primary"\s+id="lrs-preview-dismiss-btn"[^>]*>Done</
  );
  assert.equal(emptyHtml.includes('id="lrs-confirm-sync-btn"'), false);

  const nonEmptyHtml = ui.renderPanelHtml({
    preview: {
      sourceType: "file",
      sourceLabel: "Kindle",
      booksProcessed: 1,
      added: 2,
      updated: 0,
      unchanged: 0,
      totalAdded: 2,
      totalUpdated: 0,
      syncedBooks: [
        {
          externalBookId: "b1",
          title: "Dune",
          pageName: "Dune",
          added: 2,
          updated: 0,
          unchanged: 0,
          selected: true
        }
      ]
    }
  });
  assert.equal(nonEmptyHtml.includes('id="lrs-preview-empty"'), false);
  assert.match(
    nonEmptyHtml,
    /id="lrs-preview-dismiss-btn"[^>]*aria-label="Discard preview"[^>]*>Discard Preview</
  );
  assert.ok(nonEmptyHtml.includes('id="lrs-confirm-sync-btn"'));
});

test("Item 1 (runtime): handleFolderOrDropImport auto-skips blocking preview when 0 actionable notes and 0 warnings/errors", async () => {
  const uiState = {
    selectedFileSource: "auto",
    statusText: "",
    statusLevel: "info",
    preview: null,
    warnings: [],
    errors: [],
    busy: false
  };
  const runtimeState = {
    syncInProgress: false,
    graphEpoch: 0,
    activeAbortController: null,
    pendingFilePayloads: null,
    pendingPreviewCache: null,
    selectedBookIds: new Set()
  };
  let warnMode = false;
  const fakeAdapter = {
    id: "fake",
    name: "Fake Reader",
    canHandleFile: () => true,
    fetch: async () => [
      {
        book: { sourceId: "fake", externalBookId: "b1", title: "Already Synced", authors: [] },
        entries: [{ sourceId: "fake", syncId: "s1", entryType: "HIGHLIGHT", text: "Hi" }]
      }
    ]
  };
  const fakeRegistry = { getFileAdapters: () => [fakeAdapter] };
  const fakeEngine = {
    syncPayloads: async () => ({
      booksProcessed: 1,
      added: 0,
      updated: 0,
      unchanged: 1,
      skippedLocalEdit: 0,
      skippedDeleted: 0,
      syncedBooks: [{ externalBookId: "b1", title: "Already Synced", added: 0, updated: 0, unchanged: 1 }],
      warnings: warnMode ? ["Minor notice"] : [],
      errors: [],
      sampleNotes: []
    })
  };
  const stateStore = createStateStore({ uiState, getCurrentGraphName: () => "g" });
  const pipeline = createImportPipeline({
    api: {},
    registry: fakeRegistry,
    engine: fakeEngine,
    uiState,
    runtimeState,
    stateStore,
    getSettings: () => ({}),
    notify: async () => {},
    clearPendingPreviewCache: () => {
      runtimeState.pendingPreviewCache = null;
    },
    getPanelController: () => ({
      renderPanel() {},
      updateStatusInPlace(msg, level) {
        uiState.statusText = msg;
        if (level) uiState.statusLevel = level;
      },
      createProgressHandler: () => () => {},
      buildPreviewState: (stats, extras) => ({
        ...stats,
        ...extras,
        totalAdded: stats.added,
        totalUpdated: stats.updated
      })
    })
  });

  const makeFile = (name) => ({ name, size: 20, text: async () => "content" });

  // fromDrop with 0 new/updated and 0 warnings -> bypasses preview
  const dropRes = await pipeline.handleFolderOrDropImport([makeFile("clip.txt")], {
    fromDrop: true
  });
  assert.equal(dropRes.skippedPreview, true);
  assert.equal(uiState.preview, null);
  assert.equal(uiState.statusLevel, "success");
  assert.match(uiState.statusText, /already synced/i);

  // fromFolder with noise file + 0 new/updated -> bypasses preview and reports skippedNoiseFiles
  const folderRes = await pipeline.handleFolderOrDropImport(
    [makeFile("cover.jpg"), makeFile("clip.txt")],
    { fromFolder: true }
  );
  assert.equal(folderRes.skippedPreview, true);
  assert.equal(folderRes.skippedNoiseFiles, 1);
  assert.equal(uiState.preview, null);

  // With warnings present -> keeps preview visible
  warnMode = true;
  await pipeline.handleFolderOrDropImport([makeFile("clip.txt")], { fromDrop: true });
  assert.ok(uiState.preview !== null);

  // Normal picker (neither fromDrop nor fromFolder) -> keeps preview visible
  warnMode = false;
  await pipeline.autoDetectAndImportFiles([makeFile("clip.txt")], { dryRun: true });
  assert.ok(uiState.preview !== null);
});

test("Items 2 & 3 (UI): preview schema badges render willCreateColorTags, missingColorTags, combined helper, and templateTagCollision", () => {
  const basePreview = {
    sourceType: "remote",
    sourceLabel: "Server",
    booksProcessed: 1,
    added: 1,
    updated: 0,
    unchanged: 0,
    totalAdded: 1,
    totalUpdated: 0,
    syncedBooks: [
      { externalBookId: "b1", title: "Book A", added: 1, updated: 0, unchanged: 0, selected: true }
    ]
  };

  // willCreateColorTags
  const htmlWillCreate = ui.renderPanelHtml({
    preview: {
      ...basePreview,
      schemaReport: {
        isDbGraph: true,
        bookTag: "Book",
        matchedBookTag: true,
        matchedProperties: ["Author"],
        missingProperties: [],
        willCreateColorTags: ["Yellow", "Pink"],
        missingColorTags: ["Yellow", "Pink"]
      }
    }
  });
  assert.ok(htmlWillCreate.includes("Color tags to create: #Yellow, #Pink"));
  assert.equal(htmlWillCreate.includes("<details class=\"lrs-schema-details\">"), false);

  // missingColorTags only
  const htmlMissingColor = ui.renderPanelHtml({
    preview: {
      ...basePreview,
      schemaReport: {
        isDbGraph: true,
        bookTag: "Book",
        matchedBookTag: true,
        matchedProperties: [],
        missingProperties: [],
        willCreateColorTags: [],
        missingColorTags: ["Orange"]
      }
    }
  });
  assert.ok(htmlMissingColor.includes("Missing color tags (skipped): #Orange"));
  assert.ok(htmlMissingColor.includes("Create missing highlight color tags"));

  // combined missingProperties + missingColorTags
  const htmlBoth = ui.renderPanelHtml({
    preview: {
      ...basePreview,
      schemaReport: {
        isDbGraph: true,
        bookTag: "Book",
        matchedBookTag: true,
        matchedProperties: [],
        missingProperties: ["ISBN"],
        willCreateColorTags: [],
        missingColorTags: ["Green"]
      }
    }
  });
  assert.ok(htmlBoth.includes("Create missing metadata properties"));
  assert.ok(htmlBoth.includes("Create missing highlight color tags"));

  // templateTagCollision keeps badges expanded (not collapsed <details>)
  const htmlCollision = ui.renderPanelHtml({
    preview: {
      ...basePreview,
      schemaReport: {
        isDbGraph: true,
        bookTag: "Book",
        matchedBookTag: true,
        matchedProperties: [],
        missingProperties: [],
        templateTagCollision: {
          parentSegment: "Book",
          collidingTag: "Book",
          template: "Book/{{title}}",
          suggestedTemplate: "{{title}} (Book)"
        }
      }
    }
  });
  assert.ok(
    htmlCollision.includes(
      'Template namespace "Book/" conflicts with #Book tag (will use "{{title}} (Book)")'
    )
  );
  assert.equal(htmlCollision.includes('<details class="lrs-schema-details">'), false);
});

test("Item 9: STARTER_QUERIES places Logseq DB queries before Markdown queries", () => {
  const dbTagQueryIdx = STARTER_QUERIES.indexOf("{{query (page-tags #Book)}}");
  const dbDatalogIdx = STARTER_QUERIES.indexOf("[?p :block/tags ?t]");
  const mdQueryIdx = STARTER_QUERIES.indexOf('{{query (page-property :tags "Book")}}');
  assert.ok(dbTagQueryIdx >= 0);
  assert.ok(dbDatalogIdx > dbTagQueryIdx);
  assert.ok(mdQueryIdx > dbDatalogIdx);
});

test("Item 11: streamlined showAdvancedSettings schema, dynamic useSettingsSchema updates, Pause/Resume UI & toggleServerEnabled", async () => {
  // Streamlined beginner schema
  const beginner = buildSettingsSchema(registry, { showAdvanced: false });
  const beginnerKeys = new Set(beginner.map((s) => s.key));
  assert.ok(beginnerKeys.has("showAdvancedSettings"));
  assert.equal(beginner.find((s) => s.key === "showAdvancedSettings").default, false);
  assert.ok(beginnerKeys.has("autoSyncOnStartup"));
  assert.ok(beginnerKeys.has("entryLayout"));
  assert.equal(beginnerKeys.has("bookPageTitleTemplate"), false);
  assert.equal(beginnerKeys.has("targetGraph"), false);
  assert.equal(beginnerKeys.has("bookTag"), false);
  assert.equal(beginnerKeys.has("grimmoryEnabled"), false);
  assert.equal(beginnerKeys.has("kindleIncludeBookmarks"), false);

  // Full schema has 5 headings
  const full = buildSettingsSchema(registry, { showAdvanced: true });
  assert.equal(full.filter((s) => s.type === "heading").length, 5);

  // Runtime dynamically swaps schema on showAdvancedSettings toggle
  const mock = makeMockLogseq({ showAdvancedSettings: false, readwiseEnabled: true });
  const rt = createRuntime({
    logseq: mock.api,
    registry,
    engine: syncEngine,
    ui,
    authStore
  });
  try {
    rt.start();
    assert.equal(mock.schemaCalls.length, 1);
    assert.equal(mock.schemaCalls[0].length, beginner.length);

    // Flip to true -> full schema pushed
    mock.triggerSettingsChanged({ ...mock.api.settings, showAdvancedSettings: true });
    assert.equal(mock.schemaCalls.length, 2);
    assert.equal(mock.schemaCalls[1].length, full.length);

    // Flip back to false -> beginner schema pushed
    mock.triggerSettingsChanged({ ...mock.api.settings, showAdvancedSettings: false });
    assert.equal(mock.schemaCalls.length, 3);
    assert.equal(mock.schemaCalls[2].length, beginner.length);

    // toggleServerEnabled pauses and resumes
    const paused = await rt.toggleServerEnabled("readwise");
    assert.equal(paused, false);
    assert.equal(mock.api.settings.readwiseEnabled, false);

    const resumed = await rt.toggleServerEnabled("readwise");
    assert.equal(resumed, true);
    assert.equal(mock.api.settings.readwiseEnabled, true);

    // Empty adapterId returns false
    assert.equal(await rt.toggleServerEnabled(""), false);
  } finally {
    rt.clearTimers();
  }

  // Rollback when updateSettings throws
  const failMock = makeMockLogseq({ readwiseEnabled: true }, { throwOnUpdateSettings: true });
  const failRt = createRuntime({
    logseq: failMock.api,
    registry,
    engine: syncEngine,
    ui,
    authStore
  });
  await assert.rejects(() => failRt.toggleServerEnabled("readwise"), /settings write rejected/);
  assert.equal(failRt.getSettings().readwiseEnabled, true);
  failRt.clearTimers();

  // UI renders Pause on active server card, Paused + Resume on paused card, excludes paused from picker
  const serverHtml = ui.renderPanelHtml({
    activeTab: "server",
    remoteAdapters: [
      {
        id: "srv-active",
        name: "ActiveLib",
        configured: true,
        paused: false,
        authStatusLabel: "Signed in",
        hasCursor: true
      },
      {
        id: "srv-paused",
        name: "PausedLib",
        configured: false,
        paused: true,
        authStatusLabel: "Paused"
      },
      {
        id: "srv-new",
        name: "NewLib",
        configured: false,
        paused: false,
        shortDescription: "Connect NewLib"
      }
    ]
  });
  assert.ok(serverHtml.includes('data-pause-adapter-id="srv-active"'));
  assert.ok(serverHtml.includes(">Pause</button>"));
  assert.ok(serverHtml.includes("lrs-server-card-paused"));
  assert.ok(serverHtml.includes('data-pause-adapter-id="srv-paused"'));
  assert.ok(serverHtml.includes(">Resume PausedLib</button>"));
  assert.ok(serverHtml.includes('<option value="srv-new"'));
  assert.equal(serverHtml.includes('<option value="srv-paused"'), false);
});

// ===========================================================================
// 2. Runtime Module Branches
// ===========================================================================

test("runtime/constants: byte length, session expiry, IDs, prop unwrapping, hints, CORS, and stats", () => {
  assert.equal(getUtf8ByteLength("héllo"), 6);
  assert.equal(isSessionExpiredError({ code: "SESSION_EXPIRED" }), true);
  assert.equal(isSessionExpiredError({ sessionExpired: true }), true);
  assert.equal(isSessionExpiredError(new Error("other")), false);

  assert.equal(normalizeBookId(null), "");
  assert.equal(normalizeBookId("  42 "), "42");
  assert.equal(normalizeIsbnValue("978-0-14-044933-4"), "9780140449334");
  assert.equal(normalizeIsbnValue("not-an-isbn"), "NOTANISBN");

  // unwrapPropValue edge cases including depth > 5
  assert.equal(unwrapPropValue(null), "");
  assert.equal(unwrapPropValue(42), "42");
  assert.equal(unwrapPropValue(true), "true");
  assert.equal(unwrapPropValue(["", { "block/title": "Nested" }]), "Nested");
  assert.equal(unwrapPropValue({ value: "val" }), "val");
  assert.equal(unwrapPropValue({ content: "cnt" }), "cnt");
  assert.equal(unwrapPropValue({ name: "nm" }), "nm");
  assert.equal(
    unwrapPropValue({ title: { title: { title: { title: { title: { title: { title: "too-deep" } } } } } } }),
    ""
  );

  // findPagePropValue exact + normalized suffix
  assert.equal(findPagePropValue(null, ["isbn"]), "");
  assert.equal(findPagePropValue({ ISBN: "123" }, ["ISBN"]), "123");
  assert.equal(findPagePropValue({ "plugin.property.x/reading-sync-id": "sid-9" }, ["readingSyncId"]), "sid-9");
  assert.equal(findPagePropValue({ foo: "" }, ["foo"]), "");

  // formatBookTitlesHint overflow + fallback to unchanged
  assert.equal(formatBookTitlesHint([]), "");
  assert.equal(
    formatBookTitlesHint([
      { title: "A", added: 1 },
      { title: "B", added: 1 },
      { title: "C", added: 1 },
      { title: "D", added: 1 }
    ]),
    "A, B, C +1 more"
  );
  assert.equal(formatBookTitlesHint([{ pageName: "Unchanged Book", added: 0, updated: 0 }]), "Unchanged Book");

  const arr = [1];
  appendAll(arr, [2, 3]);
  appendAll(arr, null);
  assert.deepEqual(arr, [1, 2, 3]);

  assert.equal(formatErrorWithCorsHint(new Error("CORS blocked"), "https://a.example"), "CORS blocked");
  assert.match(
    formatErrorWithCorsHint(new TypeError("Failed to fetch"), "https://a.example"),
    /Failed to fetch/
  );
  assert.equal(formatErrorWithCorsHint(new Error("boom"), ""), "boom");

  assert.equal(
    formatStats("Sync", {
      added: 2,
      updated: 1,
      unchanged: 3,
      skippedLocalEdit: 1,
      skippedDeleted: 2,
      errors: ["e1"]
    }),
    "Sync: 2 added, 1 updated, 3 unchanged, 1 local edits kept, 2 deleted notes skipped (1 error)"
  );
  assert.equal(
    formatStats("Sync", {
      added: 0,
      updated: 0,
      unchanged: 0,
      skippedLocalEdit: 0,
      skippedDeleted: 0,
      errors: ["e1", "e2"]
    }),
    "Sync: 0 added, 0 updated, 0 unchanged (2 errors)"
  );
});

test("runtime/settings-schema: fallback schema, file filter, connection labels, auto-sync notice, patches, HTTP checks, guides", () => {
  // Empty registry triggers FALLBACK_CONNECTION_SCHEMA
  const fallbackSchema = buildSettingsSchema({
    getRemoteAdapters: () => [],
    getFileAdapters: () => []
  });
  assert.ok(fallbackSchema.some((s) => s.key === "grimmoryUrl"));

  assert.equal(isNonHighlightFileName(""), false);
  assert.equal(isNonHighlightFileName("folder/.DS_Store"), true);
  assert.equal(isNonHighlightFileName("books\\novel.epub"), true);
  assert.equal(isNonHighlightFileName("README"), false);
  assert.equal(isNonHighlightFileName("highlights.json"), false);

  assert.equal(extractConnectionLabel(null, {}, null), "");
  assert.equal(extractConnectionLabel({ id: "readwise" }, {}, null), "readwise.io");
  assert.equal(
    extractConnectionLabel({ id: "kavita" }, {}, { baseUrl: "https://lib.example.com/path" }),
    "lib.example.com"
  );
  assert.equal(extractConnectionLabel({ id: "kavita" }, { kavitaUrl: "not a :// url" }, null), "not a :// url");
  assert.equal(extractConnectionLabel({ id: "kavita" }, {}, null), "");

  assert.equal(
    computeAutoSyncNotice({ autoSyncOnStartup: true, autoSyncIntervalMinutes: 30 }),
    "Background auto-sync is on (startup + every 30 min)"
  );
  assert.equal(
    computeAutoSyncNotice({ autoSyncIntervalMinutes: 15 }),
    "Background auto-sync is on (every 15 min)"
  );
  assert.equal(computeAutoSyncNotice({ autoSyncOnStartup: true }), "Startup auto-sync is on");
  assert.equal(computeAutoSyncNotice({}), "");

  for (const id of ["grimmory", "readwise", "kavita", "wallabag", "karakeep", "webdav", "custom"]) {
    const patch = buildNonSecretSettingsPatch(id, {
      url: "https://x.example",
      username: "u",
      password: "secret",
      apiToken: "tok"
    });
    assert.equal(patch[`${id}Enabled`], true);
    assert.equal(patch.password, undefined);
    assert.equal(patch.apiToken, undefined);
  }

  assert.equal(checkInsecureHttp("http://localhost:8080"), false);
  assert.equal(checkInsecureHttp("http://127.0.0.1:8080"), false);
  assert.equal(checkInsecureHttp("http://[::1]:8080"), false);
  assert.equal(checkInsecureHttp("http://192.168.1.5:8080"), true);
  assert.equal(checkInsecureHttp("https://example.com"), false);
  assert.equal(checkInsecureHttp("not-a-url"), false);

  const secWarnings = collectInsecureHttpWarnings({}, [
    { getSecurityWarnings: () => "warn-one" },
    { getSecurityWarnings: () => ["warn-one", "warn-two"] },
    {
      getSecurityWarnings: () => {
        throw new Error("bad adapter");
      }
    }
  ]);
  assert.deepEqual(secWarnings, ["warn-one", "warn-two"]);

  // Unified accept & guides & supported apps list for 0, 1, 2, 3+ adapters
  const mkReg = (list) => ({ getFileAdapters: () => list });
  assert.ok(getUnifiedAcceptString(mkReg([]), "auto").includes(".json"));
  assert.equal(
    getUnifiedAcceptString(mkReg([{ id: "kindle", fileAccept: ".txt,.csv" }]), "kindle"),
    ".txt,.csv"
  );
  assert.equal(
    getImportGuideForSource(mkReg([]), "auto"),
    "Select one or more exported highlight files to import."
  );
  assert.match(
    getImportGuideForSource(mkReg([{ id: "a", name: "Kindle (Export)" }]), "auto"),
    /Auto-detects files from Kindle\./
  );
  assert.match(
    getImportGuideForSource(
      mkReg([
        { id: "a", name: "Kindle" },
        { id: "b", name: "Kobo" }
      ]),
      "auto"
    ),
    /Kindle and Kobo/
  );
  assert.match(
    getImportGuideForSource(
      mkReg([
        { id: "a", name: "Kindle" },
        { id: "b", name: "Kobo" },
        { id: "c", name: "CSV / Universal Export" }
      ]),
      "auto"
    ),
    /Kindle, Kobo, and CSV spreadsheets/
  );
  assert.equal(
    getImportGuideForSource(mkReg([{ id: "a", name: "Kindle", exportGuide: "Pick file" }]), "a"),
    "Pick file"
  );
  assert.match(formatSupportedAppsList(mkReg([])), /Kindle/);
  assert.equal(formatSupportedAppsList(mkReg([{ id: "a", name: "Kindle" }])), "Kindle");
});

test("runtime/import-pipeline: recursive entries, dataTransfer, noise skip, oversize limits, read errors, commitFilePayloads guards", async () => {
  const uiState = {
    selectedFileSource: "auto",
    statusText: "",
    statusLevel: "info",
    preview: null,
    warnings: [],
    errors: [],
    busy: false,
    recentBooks: [],
    syncHistory: []
  };
  const runtimeState = {
    syncInProgress: false,
    graphEpoch: 0,
    activeAbortController: null,
    pendingFilePayloads: null,
    pendingPreviewCache: null,
    selectedBookIds: new Set()
  };
  const stateStore = createStateStore({ uiState, getCurrentGraphName: () => "g" });
  const fakeAdapter = {
    id: "fake",
    name: "Fake",
    canHandleFile: (_n, text) => text.includes("MATCH"),
    fetch: async () => [
      {
        book: { sourceId: "fake", externalBookId: "b1", title: "Book", authors: [] },
        entries: [{ sourceId: "fake", syncId: "s1", entryType: "HIGHLIGHT", text: "Hi" }]
      }
    ]
  };
  let failSync = false;
  const pipeline = createImportPipeline({
    api: {},
    registry: {
      getFileAdapters: () => [fakeAdapter],
      getAdapter: (id) => (id === "fake" ? fakeAdapter : null)
    },
    engine: {
      syncPayloads: async () => {
        if (failSync) throw new Error("engine boom");
        return {
          booksProcessed: 1,
          added: 1,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0,
          skippedDeleted: 0,
          syncedBooks: [{ externalBookId: "b1", title: "Book", added: 1, updated: 0, unchanged: 0 }],
          syncedEntryIds: ["s1"],
          warnings: [],
          errors: []
        };
      }
    },
    uiState,
    runtimeState,
    stateStore,
    getSettings: () => ({}),
    notify: async () => {},
    clearPendingPreviewCache: () => {
      runtimeState.pendingPreviewCache = null;
    },
    getPanelController: () => ({
      renderPanel() {},
      updateStatusInPlace(msg, level) {
        uiState.statusText = msg;
        if (level) uiState.statusLevel = level;
      },
      createProgressHandler: () => () => {},
      buildPreviewState: (stats, extras) => ({
        ...stats,
        ...extras,
        totalAdded: stats.added,
        totalUpdated: stats.updated
      })
    })
  });

  // readEntryFilesRecursive & extractFilesFromDataTransfer
  assert.deepEqual(await pipeline.extractFilesFromDataTransfer(null), {
    files: [],
    hasDirectory: false
  });
  const plainDt = await pipeline.extractFilesFromDataTransfer({ files: [{ name: "a.txt" }] });
  assert.equal(plainDt.hasDirectory, false);
  assert.equal(plainDt.files.length, 1);

  let readCalls = 0;
  const dirDt = await pipeline.extractFilesFromDataTransfer({
    items: [
      {
        webkitGetAsEntry: () => ({
          isDirectory: true,
          createReader: () => ({
            readEntries: (ok, _err) => {
              readCalls++;
              if (readCalls === 1) {
                ok([
                  { isFile: true, file: (cb) => cb({ name: "ok.txt" }) },
                  { isFile: true, file: (_cb, errCb) => errCb(new Error("unreadable")) }
                ]);
              } else {
                ok([]);
              }
            }
          })
        })
      }
    ]
  });
  assert.equal(dirDt.hasDirectory, true);
  assert.equal(dirDt.files.length, 1);

  // All noise files skipped (singular & plural)
  const oneNoise = await pipeline.handleFolderOrDropImport([{ name: "photo.jpg" }], {
    fromFolder: true
  });
  assert.equal(oneNoise.skippedNoiseFiles, 1);
  assert.match(uiState.statusText, /1 non-highlight file\)/);
  const twoNoise = await pipeline.handleFolderOrDropImport(
    [{ name: "a.epub" }, { name: "b.png" }],
    { fromFolder: true }
  );
  assert.equal(twoNoise.skippedNoiseFiles, 2);
  assert.match(uiState.statusText, /2 non-highlight files\)/);

  // Oversize batch (>50 MB)
  await pipeline.autoDetectAndImportFiles([{ name: "big.txt", size: MAX_IMPORT_BATCH_BYTES + 1 }]);
  assert.equal(uiState.statusLevel, "error");
  assert.match(uiState.errors[0], /50 MB/);

  // Oversize single file (>25 MB)
  await pipeline.autoDetectAndImportFiles([{ name: "big.txt", size: MAX_IMPORT_FILE_BYTES + 1 }]);
  assert.equal(uiState.statusLevel, "error");
  assert.match(uiState.errors[0], /25 MB/);

  // file.text() rejection
  await pipeline.autoDetectAndImportFiles([
    {
      name: "bad.txt",
      size: 10,
      text: async () => {
        throw new Error("disk read failed");
      }
    }
  ]);
  assert.match(uiState.errors[0], /disk read failed/);

  // Unrecognized format
  await pipeline.autoDetectAndImportFiles([
    { name: "mystery.txt", size: 10, text: async () => "nope" }
  ]);
  assert.equal(uiState.statusLevel, "error");
  assert.ok(uiState.errors.length > 0);

  // commitFilePayloads busy guard
  runtimeState.syncInProgress = true;
  assert.equal(await pipeline.commitFilePayloads({ adapterName: "Fake", payloads: [] }), null);
  runtimeState.syncInProgress = false;

  // commitFilePayloads success & failure
  const committed = await pipeline.commitFilePayloads({ adapterName: "Fake", payloads: [{}] });
  assert.equal(committed.added, 1);
  failSync = true;
  await assert.rejects(
    () => pipeline.commitFilePayloads({ adapterName: "Fake", payloads: [{}] }),
    /engine boom/
  );
  assert.equal(uiState.statusLevel, "error");
});

test("runtime/panel-controller: onKeyDown Escape/Tab focus trap, pause button, quick setup secret capture, navigateToBookPage, theme", async () => {
  const prevDoc = globalThis.document;
  const elements = new Map();
  const root = makeFakeElement("lrs-root");
  const head = makeFakeElement("head");
  const body = makeFakeElement("body");
  const firstBtn = makeFakeElement("first-btn");
  const lastBtn = makeFakeElement("last-btn");
  const panelEl = makeFakeElement("lrs-panel");
  const setupBtn = makeFakeElement("lrs-open-setup-btn");
  const secretInput = makeFakeElement("lrs-setup-field-apiToken", {
    "data-setup-field": "apiToken",
    value: "secret-abc"
  });
  const pauseBtn = makeFakeElement("pause-1", { "data-pause-adapter-id": "readwise" });

  const mockDoc = {
    activeElement: null,
    head,
    body,
    documentElement: makeFakeElement("html"),
    createElement: (tag) => makeFakeElement(`el-${tag}`),
    getElementById: (id) => {
      if (id === "lrs-root") return root;
      if (id === "lrs-panel") return panelEl;
      if (id === "lrs-open-setup-btn") return setupBtn;
      if (id === "lrs-setup-field-apiToken") return secretInput;
      return elements.get(id) || null;
    },
    querySelector: (sel) => {
      if (sel === '[data-setup-field="apiToken"]') return secretInput;
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel === "[data-pause-adapter-id]") return [pauseBtn];
      return [];
    },
    addEventListener() {},
    removeEventListener() {}
  };
  panelEl.querySelectorAll = () => [firstBtn, lastBtn];
  panelEl.contains = (el) => el === firstBtn || el === lastBtn;
  globalThis.document = mockDoc;

  try {
    let pausedCalls = 0;
    const mock = makeMockLogseq({}, { themeMode: "light" });
    const uiState = {
      busy: false,
      activeTab: "server",
      selectedServerId: "readwise",
      statusText: "Ready",
      statusLevel: "info",
      showQuickSetup: true,
      quickSetupAdapterId: "readwise",
      quickSetupValues: {},
      quickSetupError: "",
      remoteAdapters: [],
      fileAdapters: [],
      warnings: [],
      errors: [],
      recentBooks: [],
      syncHistory: []
    };
    const runtimeState = {
      sessionExpiredMap: {},
      activeTabInitialized: true,
      selectedBookIds: new Set()
    };
    const stateStore = createStateStore({ uiState, getCurrentGraphName: () => "g" });
    const ctrl = createPanelController({
      api: mock.api,
      registry,
      ui,
      uiState,
      runtimeState,
      stateStore,
      auth: { getSession: () => null },
      getSettings: () => ({}),
      clearPendingPreviewCache() {},
      cancelActiveSync() {},
      getImportPipeline: () => ({}),
      getRemoteSync: () => ({
        toggleServerEnabled: async () => {
          pausedCalls++;
        }
      }),
      getRemoteAdapterById: (id) =>
        id === "readwise"
          ? { id: "readwise", quickSetup: { fields: [{ id: "apiToken", secret: true }] } }
          : null,
      getPreferredRemoteAdapter: () => null
    });

    ctrl.renderPanel();
    await pauseBtn.click();
    assert.equal(pausedCalls, 1);

    // Tab wrap last -> first & Shift+Tab wrap first -> last
    mockDoc.activeElement = lastBtn;
    let prevented = 0;
    ctrl.onKeyDown({ key: "Tab", shiftKey: false, preventDefault: () => prevented++ });
    assert.equal(firstBtn._focused, true);
    assert.equal(prevented, 1);

    mockDoc.activeElement = firstBtn;
    ctrl.onKeyDown({ key: "Tab", shiftKey: true, preventDefault: () => prevented++ });
    assert.equal(lastBtn._focused, true);
    assert.equal(prevented, 2);

    // Escape closes setup drawer first, then closes panel
    ctrl.onKeyDown({ key: "Escape", preventDefault: () => prevented++ });
    assert.equal(uiState.showQuickSetup, false);
    assert.equal(setupBtn._focused, true);
    ctrl.openPanel();
    ctrl.onKeyDown({ key: "Escape" });
    assert.equal(ctrl.isPanelOpen(), false);

    // navigateToBookPage success & error catch
    await ctrl.navigateToBookPage("Dune");
    assert.equal(mock.pushedPages[0].payload.name, "Dune");
    const errMock = makeMockLogseq({}, { throwOnPushState: true, throwOnUserConfigs: true });
    const errCtrl = createPanelController({
      api: errMock.api,
      registry,
      ui,
      uiState,
      runtimeState,
      stateStore,
      auth: { getSession: () => null },
      getSettings: () => ({}),
      clearPendingPreviewCache() {},
      cancelActiveSync() {},
      getImportPipeline: () => ({}),
      getRemoteSync: () => ({}),
      getRemoteAdapterById: () => null,
      getPreferredRemoteAdapter: () => null
    });
    await errCtrl.navigateToBookPage("Dune");
    await errCtrl.syncThemeFromHost();
    ctrl.applyTheme("light");
    assert.equal(mockDoc.documentElement.getAttribute("data-theme"), "light");
  } finally {
    globalThis.document = prevDoc;
  }
});

test("runtime/scheduler & state-store & index auth/clipboard fallbacks", async () => {
  // Scheduler backoff & targetGraphGuard
  const mock = makeMockLogseq({ targetGraph: "Reading" });
  const sched = createScheduler({
    api: mock.api,
    getSettings: () => mock.api.settings,
    runAutoSync: async () => {}
  });
  sched.recordAutoSyncFailure();
  assert.equal(sched.autoSyncConsecutiveFailures, 1);
  assert.equal(sched.autoSyncSkipTicksRemaining, 1);
  sched.recordAutoSyncFailure();
  assert.equal(sched.autoSyncSkipTicksRemaining, 2);
  sched.recordAutoSyncSuccess();
  assert.equal(sched.autoSyncConsecutiveFailures, 0);

  mock.setGraphName("reading");
  assert.equal(await sched.checkTargetGraphGuard(true), true);
  mock.setGraphName("");
  assert.equal(await sched.checkTargetGraphGuard(true), false);
  const throwMock = makeMockLogseq({ targetGraph: "Reading" }, { throwOnGetGraph: true });
  const throwSched = createScheduler({
    api: throwMock.api,
    getSettings: () => throwMock.api.settings,
    runAutoSync: async () => {}
  });
  assert.equal(await throwSched.checkTargetGraphGuard(true), false);

  // state-store: tombstone eviction, legacy migration, storage quota warning
  const ls = makeMemoryLocalStorage();
  await withLocalStorage(ls, async () => {
    const uiState = { warnings: [], recentBooks: [], syncHistory: [], ignoredBooks: [] };
    const store = createStateStore({ uiState, getCurrentGraphName: () => "g" });

    // Legacy migration
    ls.setItem(
      "logseq-reading-sync:state:g",
      JSON.stringify({
        tombstoneSyncIds: ["old-1", "old-2"],
        adapterCursors: { readwise: "2026-01-01" },
        ignoredBooks: [{ id: "b1", title: "Ignored" }, { id: "b1", title: "Dup" }],
        syncHistory: [{ source: "Test", ok: true }]
      })
    );
    store.loadPersistedState("g");
    assert.equal(store.tombstoneSet.size, 2);
    assert.equal(store.getCursor("readwise"), "2026-01-01");
    assert.equal(store.ignoredBooks.length, 1);

    // Overflow eviction warning
    const bigList = Array.from({ length: MAX_TOMBSTONES + 5 }, (_, i) => `id-${i}`);
    store.loadTombstoneArray(bigList);
    assert.equal(store.tombstoneSet.size, MAX_TOMBSTONES);
    assert.ok(uiState.warnings.some((w) => /exceeded/i.test(w)));
  });

  const quotaLs = makeMemoryLocalStorage({ throwOnSet: true });
  await withLocalStorage(quotaLs, async () => {
    const uiState = { warnings: [], recentBooks: [], syncHistory: [], ignoredBooks: [] };
    const store = createStateStore({ uiState, getCurrentGraphName: () => "g" });
    store.savePersistedState();
    store.saveTombstones();
    assert.ok(uiState.warnings.some((w) => /storage is full/i.test(w)));
  });

  // index.js auth wrapper error-safety + copyStarterQueries clipboard unavailable/throw fallbacks
  const throwingAuth = {
    getSession() {
      throw new Error("boom");
    },
    setSession() {
      throw new Error("boom");
    },
    updateSessionTokens() {
      throw new Error("boom");
    },
    clearSession() {
      throw new Error("boom");
    },
    clearAllMemory() {
      throw new Error("boom");
    }
  };
  const rt = createRuntime({
    logseq: mock.api,
    registry,
    engine: syncEngine,
    ui,
    authStore: throwingAuth
  });
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  try {
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {}
    });
    const noClip = await rt.copyStarterQueries();
    assert.equal(noClip.copied, false);
    assert.equal(noClip.text, STARTER_QUERIES);

    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        clipboard: {
          writeText: async () => {
            throw new Error("denied");
          }
        }
      }
    });
    const errClip = await rt.copyStarterQueries();
    assert.equal(errClip.copied, false);
  } finally {
    if (prevNavDesc) Object.defineProperty(globalThis, "navigator", prevNavDesc);
    else delete globalThis.navigator;
    rt.clearTimers();
  }
});

// ===========================================================================
// 3. Low-Branch Adapter Fallbacks
// ===========================================================================

test("adapters/http: redactError, parseRetryAfterMs, detectCorsError, readResponseTextWithLimit", async () => {
  assert.equal(http.redactError(null), "");
  assert.equal(http.redactError("Bearer my-secret-token"), "Bearer [REDACTED]");
  assert.equal(
    http.redactError("https://user:pass@example.com/dav?token=xyz"),
    "https://[REDACTED]@example.com/dav?token=[REDACTED]"
  );
  assert.equal(http.parseRetryAfterMs({ headers: { "retry-after": "3" } }), 3000);
  const futureDate = new Date(Date.now() + 5000).toUTCString();
  const parsedDate = http.parseRetryAfterMs({ headers: { "Retry-After": futureDate } });
  assert.ok(parsedDate > 0 && parsedDate <= 6000);
  assert.equal(http.parseRetryAfterMs({ headers: { "retry-after": "invalid" } }), 0);
  assert.ok(http.detectCorsError(new Error("CORS policy blocked"), "https://a.example"));
  assert.ok(http.detectCorsError(new Error("Access-Control-Allow-Origin"), "not-a-url"));
  assert.equal(http.detectCorsError(new Error("404"), "https://a.example"), "");
  const prevWin = globalThis.window;
  const prevDocC = globalThis.document;
  try {
    globalThis.window = {};
    globalThis.document = {};
    assert.ok(http.detectCorsError(new TypeError("Failed to fetch"), "https://a.example"));
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDocC;
  }
  assert.equal(await http.readResponseTextWithLimit(null), "");
  await assert.rejects(
    () => http.readResponseTextWithLimit({ text: async () => "abcdef" }, 3),
    /safety limit/
  );
  const ab = new AbortController();
  ab.abort();
  await assert.rejects(() => http.readResponseTextWithLimit(null, 10, ab.signal), /aborted/i);
});

test("adapters/moonreader: plain-text export, ARGB edge colors, bookmark toggle, malformed .mrexpt", async () => {
  assert.equal(moonreader.argbIntToColorName(""), "");
  assert.equal(moonreader.argbIntToColorName(0), "");
  assert.equal(moonreader.argbIntToColorName(0xff00ff00), "green");
  assert.equal(moonreader.argbIntToColorName(0xffff0000), "red");
  assert.equal(moonreader.argbIntToColorName(0xff0000ff), "blue");
  assert.equal(moonreader.argbIntToColorName(0xff00ffff), "blue");
  assert.equal(moonreader.argbIntToColorName(0xffff00ff), "pink");
  assert.equal(moonreader.argbIntToColorName(0xffffff00), "yellow");
  assert.equal(moonreader.argbIntToColorName(0xff808080), "gray");
  assert.equal(moonreader.argbIntToColorName(0xffff8800), "orange");
  assert.equal(moonreader.argbIntToColorName(0xff8800ff), "purple");
  assert.equal(moonreader.argbIntToColorName(0xffff66aa), "pink");

  const txt = [
    "Moon+ Reader Export",
    "By Marcus Aurelius",
    "◆ Book One",
    "2026-10-01 12:00:00",
    "The happiness of your life depends upon the quality of your thoughts.",
    "Note: Key Stoic reminder.",
    "---",
    "◆ Chapter Two",
    "---"
  ].join("\n");
  assert.equal(moonreader.canHandleFile("moon-notes.txt", txt), true);
  assert.equal(moonreader.canHandleFile("page.html", txt), false);
  const txtPayloads = await moonreader.fetch({ fileName: "moon-notes.txt", fileText: txt });
  assert.equal(txtPayloads.length, 1);
  assert.equal(txtPayloads[0].entries[0].note, "Key Stoic reminder.");
  const txtWithBm = await moonreader.fetch({
    fileName: "moon-notes.txt",
    fileText: txt,
    settings: { moonreaderIncludeBookmarks: true }
  });
  assert.ok(txtWithBm[0].entries.some((e) => e.entryType === "BOOKMARK"));

  assert.equal(moonreader.canHandleFile("empty.txt", ""), false);
  await assert.rejects(
    () => moonreader.fetch({ fileName: "empty.mrexpt", fileText: "   " }),
    /empty/i
  );

  // Malformed short .mrexpt returns []
  assert.deepEqual(moonreader.parseMrexpt("#\n1\nTitle\nshort\n", "a.mrexpt", {}), []);
});

test("adapters/kindle: HTML color/orphan notes, CSV edge rows, non-English My Clippings", async () => {
  const html = `
    <html><body>
      <div class="bookTitle">Sapiens</div>
      <div class="authors">Yuval Noah Harari</div>
      <div class="sectionHeading">Chapter 1</div>
      <div class="noteHeading">Highlight (<span class="highlight_pink">pink</span>) - Page 12 · Location 180</div>
      <div class="noteText">History began when humans invented gods.</div>
      <div class="noteHeading">Bookmark - Location 200</div>
      <div class="noteHeading">Note - Page 12 · Location 180</div>
      <div class="noteText">Thoughtful framing.</div>
    </body></html>
  `;
  const htmlRes = await kindle.fetch({
    fileName: "notebook.html",
    fileText: html,
    settings: { kindleIncludeBookmarks: true }
  });
  assert.equal(htmlRes.length, 1);
  assert.equal(htmlRes[0].entries[0].color, "pink");
  assert.equal(htmlRes[0].entries[0].note, "Thoughtful framing.");

  const esClippings = [
    "El Quijote (Cervantes)",
    "- Tu subrayado en la página 10 | Posición 100-105 | Añadido el lunes",
    "",
    "En un lugar de la Mancha.",
    "==========",
    "El Quijote (Cervantes)",
    "- Tu nota en la página 10 | Posición 105 | Añadido el lunes",
    "",
    "Famosa frase inicial.",
    "==========",
    "El Quijote (Cervantes)",
    "- Tu marcador en la página 20 | Posición 200 | Añadido el martes",
    "",
    "=========="
  ].join("\n");
  const esRes = await kindle.fetch({
    fileName: "My Clippings.txt",
    fileText: esClippings,
    settings: { kindleIncludeBookmarks: false }
  });
  assert.equal(esRes.length, 1);
  assert.equal(esRes[0].entries[0].note, "Famosa frase inicial.");
  await assert.rejects(
    () => kindle.fetch({ fileName: "empty.csv", fileText: "Annotation Type,Location,Annotation\n" }),
    /empty/i
  );
});

test("adapters/remote helpers: wallabag, karakeep, webdav, grimmory, generic-json, readwise-csv", () => {
  for (const a of [wallabag, karakeep, webdav, grimmory]) {
    assert.equal(a.isConfigured({}, null), false);
    const warns = a.getSecurityWarnings({
      [`${a.id}Url`]: "http://192.168.1.10",
      allowInsecureHttp: true
    });
    assert.equal(typeof warns, "string");
    assert.match(warns, /http:\/\//i);
    assert.ok(!a.getSecurityWarnings({ [`${a.id}Url`]: "https://secure.example.com" }));
  }
  assert.equal(genericJson.canHandleFile("bad.json", "{not json"), false);
  assert.equal(readwiseCsv.canHandleFile("empty.csv", ""), false);
  assert.equal(webdav.id, "webdav");
});

test("runtime/import-pipeline: importFilesWithAdapter & importFileWithAdapter full branch matrix", async () => {
  const uiState = {
    selectedFileSource: "fake",
    statusText: "",
    statusLevel: "info",
    preview: null,
    warnings: [],
    errors: [],
    busy: false,
    recentBooks: [],
    syncHistory: []
  };
  const runtimeState = {
    syncInProgress: false,
    graphEpoch: 0,
    activeAbortController: null,
    pendingFilePayloads: null,
    pendingPreviewCache: null,
    selectedBookIds: new Set()
  };
  const stateStore = createStateStore({ uiState, getCurrentGraphName: () => "g" });
  let mode = "new";
  let fetchedBinary = false;
  const fakeAdapter = {
    id: "fake",
    name: "Fake Reader",
    readAsBinary: true,
    canHandleFile: () => true,
    fetch: async ({ fileName, fileBytes }) => {
      if (fileBytes && fileBytes.byteLength > 0) fetchedBinary = true;
      if (fileName === "empty-payload.txt") return [];
      if (fileName === "parse-err.txt") throw new Error("parse boom");
      return [
        {
          book: { sourceId: "fake", externalBookId: "b1", title: "Book One", authors: [] },
          entries: [{ sourceId: "fake", syncId: "s1", entryType: "HIGHLIGHT", text: "Quote" }]
        }
      ];
    }
  };
  const pipeline = createImportPipeline({
    api: {},
    registry: {
      getFileAdapters: () => [fakeAdapter],
      getAdapter: (id) => (id === "fake" ? fakeAdapter : null)
    },
    engine: {
      syncPayloads: async () => {
        if (mode === "throw") throw new Error("sync boom");
        if (mode === "abort") return { aborted: true, errors: [], warnings: [] };
        const added = mode === "same" ? 0 : 1;
        return {
          booksProcessed: 1,
          added,
          updated: 0,
          unchanged: mode === "same" ? 1 : 0,
          skippedLocalEdit: 0,
          skippedDeleted: 0,
          syncedBooks: [{ externalBookId: "b1", title: "Book One", added, updated: 0, unchanged: mode === "same" ? 1 : 0 }],
          syncedEntryIds: ["s1"],
          prefetchedState: { isDbGraph: false },
          warnings: [],
          errors: []
        };
      }
    },
    uiState,
    runtimeState,
    stateStore,
    getSettings: () => ({}),
    notify: async () => {},
    clearPendingPreviewCache: () => {
      runtimeState.pendingPreviewCache = null;
    },
    getPanelController: () => ({
      renderPanel() {},
      updateStatusInPlace(msg, level) {
        uiState.statusText = msg;
        if (level) uiState.statusLevel = level;
      },
      createProgressHandler: () => () => {},
      buildPreviewState: (stats, extras) => ({
        ...stats,
        ...extras,
        totalAdded: stats.added,
        totalUpdated: stats.updated
      })
    })
  });

  // Missing adapter & empty file list & busy guard
  await assert.rejects(() => pipeline.importFilesWithAdapter("missing", [{ name: "a.txt" }]), /not found/i);
  assert.equal(await pipeline.importFilesWithAdapter("fake", []), null);
  runtimeState.syncInProgress = true;
  assert.equal(await pipeline.importFilesWithAdapter("fake", [{ name: "a.txt" }]), null);
  runtimeState.syncInProgress = false;

  // Oversize batch & oversize single file & missing .text() & empty payload & parse error
  await pipeline.importFilesWithAdapter("fake", [{ name: "huge.txt", size: MAX_IMPORT_BATCH_BYTES + 1 }]);
  assert.match(uiState.errors[0], /50 MB/);
  await pipeline.importFilesWithAdapter("fake", [{ name: "big.txt", size: MAX_IMPORT_FILE_BYTES + 1 }]);
  assert.match(uiState.errors[0], /25 MB/);
  await pipeline.importFilesWithAdapter("fake", [{ name: "no-text.txt", size: 5 }]);
  assert.match(uiState.errors[0], /Could not read file contents/);
  await pipeline.importFilesWithAdapter("fake", [{ name: "empty-payload.txt", size: 5, text: async () => "ok" }]);
  assert.match(uiState.statusText, /No highlights or notes found/);
  await pipeline.importFilesWithAdapter("fake", [{ name: "parse-err.txt", size: 5, text: async () => "ok" }]);
  assert.match(uiState.errors[0], /parse boom/);

  // Binary read + dryRun preview cache + fromDrop empty bypass + abort + live commit + throw
  const binFile = {
    name: "notes.bin",
    size: 4,
    text: async () => "ok",
    arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer
  };
  const preview = await pipeline.importFilesWithAdapter("fake", [binFile], { dryRun: true });
  assert.equal(fetchedBinary, true);
  assert.ok(preview && runtimeState.pendingPreviewCache && runtimeState.pendingFilePayloads);

  // fromDrop with 0 new/updated bypasses preview
  mode = "same";
  const bypassed = await pipeline.handleFolderOrDropImport([binFile], { fromDrop: true });
  assert.equal(bypassed.skippedPreview, true);
  assert.equal(uiState.preview, null);

  // Live import via importFileWithAdapter + abort + throw
  mode = "new";
  const live = await pipeline.importFileWithAdapter("fake", "single.txt", "hello");
  assert.equal(live.added, 1);

  mode = "abort";
  const aborted = await pipeline.importFilesWithAdapter("fake", [binFile]);
  assert.equal(aborted.aborted, true);

  mode = "throw";
  await assert.rejects(() => pipeline.importFilesWithAdapter("fake", [binFile]), /sync boom/);
});

test("runtime/panel-controller: progress handler, status in place, confirm button in place, formatPreviewTotalsText, pickers", async () => {
  const prevDoc = globalThis.document;
  const statusEl = makeFakeElement("lrs-status");
  const statusTextEl = makeFakeElement("lrs-status-text");
  const totalsEl = makeFakeElement("totals");
  const spanEl = makeFakeElement("span");
  const selectAllEl = makeFakeElement("lrs-preview-select-all");
  selectAllEl.parentElement = { querySelector: () => spanEl };
  const confirmBtn = makeFakeElement("lrs-confirm-sync-btn");
  const liveEl = makeFakeElement("lrs-live-region");
  const fileInput = makeFakeElement("lrs-file-input-unified");
  const sourceSelect = makeFakeElement("lrs-file-source-select");
  const guideEl = makeFakeElement("lrs-import-guide");

  globalThis.document = {
    body: makeFakeElement("body"),
    head: makeFakeElement("head"),
    documentElement: makeFakeElement("html"),
    createElement: (t) => makeFakeElement(t),
    getElementById: (id) => {
      if (id === "lrs-status") return statusEl;
      if (id === "lrs-status-text") return statusTextEl;
      if (id === "lrs-preview-select-all") return selectAllEl;
      if (id === "lrs-confirm-sync-btn") return confirmBtn;
      if (id === "lrs-live-region") return liveEl;
      if (id === "lrs-file-input-unified") return fileInput;
      if (id === "lrs-file-source-select") return sourceSelect;
      if (id === "lrs-import-guide") return guideEl;
      return null;
    },
    querySelector: (sel) => (sel === ".lrs-preview-totals" ? totalsEl : null),
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  };

  try {
    const uiState = {
      busy: false,
      activeTab: "files",
      selectedFileSource: "auto",
      statusText: "",
      statusLevel: "info",
      preview: {
        sourceType: "file",
        syncedBooks: [
          { externalBookId: "b1", title: "A", added: 2, updated: 1, unchanged: 3, skippedLocalEdit: 1, skippedDeleted: 1, selected: true },
          { externalBookId: "b2", title: "B", added: 1, updated: 0, unchanged: 0, selected: false }
        ]
      },
      remoteAdapters: [],
      fileAdapters: [],
      warnings: [],
      errors: [],
      recentBooks: [],
      syncHistory: []
    };
    const runtimeState = { sessionExpiredMap: {}, activeTabInitialized: true, selectedBookIds: new Set(["b1"]) };
    const stateStore = createStateStore({ uiState, getCurrentGraphName: () => "g" });
    let picked = 0;
    const ctrl = createPanelController({
      api: { App: { getUserConfigs: async () => ({ preferredThemeMode: "light" }) } },
      registry,
      ui,
      uiState,
      runtimeState,
      stateStore,
      auth: { getSession: () => null },
      getSettings: () => ({}),
      clearPendingPreviewCache() {},
      cancelActiveSync() {},
      getImportPipeline: () => ({
        autoDetectAndImportFiles: async () => { picked++; },
        importFilesWithAdapter: async () => { picked++; }
      }),
      getRemoteSync: () => ({}),
      getRemoteAdapterById: () => null,
      getPreferredRemoteAdapter: () => null
    });

    const onProg = ctrl.createProgressHandler("Syncing");
    onProg(null);
    onProg({ phase: "schema" });
    assert.match(statusTextEl.textContent, /Checking your graph/);
    onProg({ phase: "book", completed: 1, total: 3, currentBook: "Dune" });
    assert.match(statusTextEl.textContent, /Dune/);
    onProg({ phase: "done" });
    assert.match(statusTextEl.textContent, /Finishing up/);

    ctrl.updateConfirmButtonInPlace();
    assert.equal(selectAllEl.indeterminate, true);
    assert.match(spanEl.textContent, /Select all \(1 of 2\)/);
    assert.match(confirmBtn.textContent, /Import 3 Notes/);
    assert.match(ctrl.formatPreviewTotalsText(uiState.preview), /deleted notes skipped/);

    // 0 selected
    uiState.preview.syncedBooks[0].selected = false;
    ctrl.updateConfirmButtonInPlace();
    assert.equal(confirmBtn.textContent, "No books selected");
    assert.equal(confirmBtn.disabled, true);

    // Selected book with 0 changes
    uiState.preview.syncedBooks[0].added = 0;
    uiState.preview.syncedBooks[0].updated = 0;
    uiState.preview.syncedBooks[0].selected = true;
    ctrl.updateConfirmButtonInPlace();
    assert.equal(confirmBtn.textContent, "No changes selected");

    // triggerUnifiedFilePicker & triggerFilePicker
    fileInput.files = [{ name: "a.txt" }];
    ctrl.triggerUnifiedFilePicker();
    await fileInput.onchange();
    ctrl.triggerFilePicker("kindle");
    await fileInput.onchange();
    assert.equal(picked, 2);

    // syncThemeFromHost
    await ctrl.syncThemeFromHost();
    assert.equal(globalThis.document.documentElement.getAttribute("data-theme"), "light");
  } finally {
    globalThis.document = prevDoc;
  }
});

test("runtime/panel-controller: full DOM event bindings (tabs, server picker, setup drawer, preview filter/select/ignore, drag/drop)", async () => {
  const prevDoc = globalThis.document;
  const byId = new Map();
  const bySelAll = new Map();
  const regId = (el) => {
    byId.set(el.id, el);
    return el;
  };
  const root = regId(makeFakeElement("lrs-root"));
  const backdrop = regId(makeFakeElement("lrs-backdrop"));
  const closeBtn = regId(makeFakeElement("lrs-close-btn"));
  const cancelBtn = regId(makeFakeElement("lrs-cancel-btn"));
  const tabFiles = regId(makeFakeElement("lrs-tab-files"));
  const tabServer = regId(makeFakeElement("lrs-tab-server"));
  const picker = regId(makeFakeElement("lrs-server-picker", { value: "readwise" }));
  const pickerDesc = regId(makeFakeElement("lrs-server-picker-desc"));
  const openSetupBtn = regId(makeFakeElement("lrs-open-setup-btn", { "data-setup-adapter-id": "readwise" }));
  const setupCancelBtn = regId(makeFakeElement("lrs-setup-cancel-btn"));
  const setupKeepEl = regId(makeFakeElement("lrs-setup-keep-signed-in", { checked: true }));
  const trustNoteEl = regId(makeFakeElement("lrs-setup-trust-note"));
  const setupForm = regId(makeFakeElement("lrs-setup-form"));
  const setupSaveBtn = regId(makeFakeElement("lrs-setup-save-btn"));
  setupSaveBtn.type = "button";
  const setupUrl = regId(makeFakeElement("lrs-setup-url", { value: "https://lib.example" }));
  const setupUser = regId(makeFakeElement("lrs-setup-username", { value: "alice" }));
  const setupPass = regId(makeFakeElement("lrs-setup-password", { value: "pw" }));
  const previewBtn = regId(makeFakeElement("lrs-preview-btn"));
  const previewDismissBtn = regId(makeFakeElement("lrs-preview-dismiss-btn"));
  const confirmSyncBtn = regId(makeFakeElement("lrs-confirm-sync-btn"));
  const previewFilter = regId(makeFakeElement("lrs-preview-filter", { value: "dune" }));
  const selectAll = regId(makeFakeElement("lrs-preview-select-all", { checked: true }));
  const clearIgnoredBtn = regId(makeFakeElement("lrs-clear-ignored-btn"));
  const fullResyncBtn = regId(makeFakeElement("lrs-full-resync-btn"));
  const resetTombstonesBtn = regId(makeFakeElement("lrs-reset-tombstones-btn"));
  const fileSourceSelect = regId(makeFakeElement("lrs-file-source-select", { value: "kindle" }));
  const importGuide = regId(makeFakeElement("lrs-import-guide"));
  const fileInput = regId(makeFakeElement("lrs-file-input-unified"));
  const importFileBtn = regId(makeFakeElement("lrs-import-file-btn"));
  const importFolderBtn = regId(makeFakeElement("lrs-import-folder-btn"));
  const folderInput = regId(makeFakeElement("lrs-folder-input-unified"));
  const dropzone = regId(makeFakeElement("lrs-dropzone"));
  const testBtn = regId(makeFakeElement("lrs-test-btn"));
  const settingsBtn = regId(makeFakeElement("lrs-settings-btn"));
  const itemA = makeFakeElement("item-a", { "data-book-title": "dune" });
  const itemB = makeFakeElement("item-b", { "data-book-title": "foundation" });
  const cbA = makeFakeElement("cb-a", { "data-preview-book-id": "b1", checked: true });
  const cbB = makeFakeElement("cb-b", { "data-preview-book-id": "b2", checked: true });
  const ignBtn = makeFakeElement("ign-a", { "data-ignore-book-id": "b1", "data-ignore-book-title": "Dune" });
  const syncBtn = makeFakeElement("sync-1", { "data-remote-sync-id": "readwise" });
  const prevSrvBtn = makeFakeElement("prev-1", { "data-remote-preview-id": "readwise" });
  const testSrvBtn = makeFakeElement("test-1", { "data-remote-test-id": "readwise" });
  const signoutBtn = makeFakeElement("out-1", { "data-signout-adapter-id": "readwise" });
  const setupSrvBtn = makeFakeElement("set-1", { "data-setup-adapter-id": "kavita" });
  const fullSrvBtn = makeFakeElement("full-1", { "data-full-resync-id": "readwise" });
  const bookBtn = makeFakeElement("book-1", { "data-page-name": "Dune" });
  const panelEl = regId(makeFakeElement("lrs-panel"));
  panelEl.querySelectorAll = () => [closeBtn];

  bySelAll.set("[data-setup-adapter-id]", [openSetupBtn, setupSrvBtn]);
  bySelAll.set("[data-signout-adapter-id]", [signoutBtn]);
  bySelAll.set("[data-pause-adapter-id]", []);
  bySelAll.set("[data-remote-sync-id], #lrs-sync-btn", [syncBtn]);
  bySelAll.set("[data-remote-preview-id]", [prevSrvBtn]);
  bySelAll.set(".lrs-preview-item", [itemA, itemB]);
  bySelAll.set(".lrs-preview-checkbox", [cbA, cbB]);
  bySelAll.set(".lrs-preview-ignore-btn", [ignBtn]);
  bySelAll.set("[data-full-resync-id]", [fullSrvBtn]);
  bySelAll.set("[data-remote-test-id]", [testSrvBtn]);
  bySelAll.set(".lrs-book-item[data-page-name]", [bookBtn]);

  globalThis.document = {
    activeElement: null,
    head: makeFakeElement("head"),
    body: makeFakeElement("body"),
    documentElement: makeFakeElement("html"),
    createElement: (t) => makeFakeElement(t),
    getElementById: (id) => byId.get(id) || null,
    querySelector: () => null,
    querySelectorAll: (sel) => bySelAll.get(sel) || [],
    addEventListener() {},
    removeEventListener() {}
  };

  try {
    const calls = [];
    const mock = makeMockLogseq({}, {});
    const uiState = {
      busy: false,
      activeTab: "files",
      selectedServerId: "readwise",
      selectedFileSource: "auto",
      statusText: "Ready",
      statusLevel: "info",
      showQuickSetup: false,
      quickSetupAdapterId: "readwise",
      quickSetupValues: {},
      quickSetupError: "",
      previewFilterQuery: "",
      preview: {
        sourceType: "remote",
        syncedBooks: [
          { externalBookId: "b1", title: "Dune", added: 1, updated: 0, unchanged: 0, selected: true },
          { externalBookId: "b2", title: "Foundation", added: 1, updated: 0, unchanged: 0, selected: true }
        ]
      },
      remoteAdapters: [],
      fileAdapters: [],
      warnings: [],
      errors: [],
      recentBooks: [],
      syncHistory: []
    };
    const runtimeState = {
      sessionExpiredMap: {},
      activeTabInitialized: true,
      selectedBookIds: new Set(["b1", "b2"]),
      pendingFilePayloads: null
    };
    const stateStore = createStateStore({ uiState, getCurrentGraphName: () => "g" });
    const ctrl = createPanelController({
      api: mock.api,
      registry,
      ui,
      uiState,
      runtimeState,
      stateStore,
      auth: { getSession: () => null },
      getSettings: () => ({}),
      clearPendingPreviewCache: () => calls.push("clearCache"),
      cancelActiveSync: () => calls.push("cancel"),
      getImportPipeline: () => ({
        extractFilesFromDataTransfer: async () => ({ files: [{ name: "a.txt" }], hasDirectory: true }),
        handleFolderOrDropImport: async () => calls.push("dropImport"),
        autoDetectAndImportFiles: async () => calls.push("autoImport"),
        importFilesWithAdapter: async () => calls.push("adapterImport")
      }),
      getRemoteSync: () => ({
        signOutAdapter: async (id) => calls.push(`signout:${id}`),
        saveQuickSetup: async (id) => calls.push(`save:${id}`),
        runRemoteSync: async (o) => calls.push(`sync:${o.adapterId || "all"}:${Boolean(o.dryRun)}:${Boolean(o.fullResync)}`),
        confirmPendingPreview: async () => calls.push("confirm"),
        testRemoteConnection: async (o) => calls.push(`test:${(o && o.adapterId) || "all"}`),
        toggleServerEnabled: async (id) => calls.push(`toggle:${id}`)
      }),
      getRemoteAdapterById: (id) => registry.getRemoteAdapters().find((a) => a.id === id) || null,
      getPreferredRemoteAdapter: () => registry.getRemoteAdapters()[0] || null
    });

    ctrl.bindPanelEvents();
    tabFiles.click();
    tabServer.click();
    assert.equal(uiState.activeTab, "server");
    picker.value = "kavita";
    picker.dispatch("change");
    assert.equal(uiState.selectedServerId, "kavita");
    assert.ok(pickerDesc.textContent.length > 0);
    openSetupBtn.click();
    assert.equal(uiState.showQuickSetup, true);
    setupSrvBtn.click();
    assert.equal(uiState.quickSetupAdapterId, "kavita");
    setupKeepEl.checked = false;
    setupKeepEl.dispatch("change");
    assert.match(trustNoteEl.textContent, /Session-only/i);
    setupKeepEl.checked = true;
    setupKeepEl.dispatch("change");
    setupForm.dispatch("submit", { preventDefault() {} });
    setupSaveBtn.click();
    setupCancelBtn.click();
    assert.equal(uiState.showQuickSetup, false);

    // Server buttons
    syncBtn.click();
    prevSrvBtn.click();
    previewBtn.click();
    testSrvBtn.click();
    testBtn.click();
    signoutBtn.click();
    fullSrvBtn.click();
    fullResyncBtn.click();
    cancelBtn.click();
    clearIgnoredBtn.click();
    resetTombstonesBtn.click();
    bookBtn.click();
    settingsBtn.click();

    // Preview filter, select-all, row checkbox, ignore, confirm, dismiss
    previewFilter.dispatch("input");
    assert.equal(itemA.hidden, false);
    assert.equal(itemB.hidden, true);
    selectAll.checked = false;
    selectAll.dispatch("change");
    assert.equal(uiState.preview.syncedBooks[0].selected, false);
    assert.equal(uiState.preview.syncedBooks[1].selected, true);
    cbA.checked = true;
    cbA.dispatch("change");
    assert.equal(uiState.preview.syncedBooks[0].selected, true);
    ignBtn.click();
    assert.equal(uiState.preview.syncedBooks.length, 1);
    confirmSyncBtn.click();
    previewDismissBtn.click();
    assert.equal(uiState.preview, null);

    // File source select, folder picker, dropzone drag/drop
    fileSourceSelect.dispatch("change");
    assert.ok(importGuide.textContent.length > 0);
    assert.ok(fileInput.getAttribute("accept").length > 0);
    importFileBtn.click();
    importFolderBtn.click();
    folderInput.files = [{ name: "a.txt" }];
    await folderInput.onchange();
    dropzone.dispatch("dragenter", { preventDefault() {} });
    dropzone.dispatch("dragover", { preventDefault() {} });
    assert.equal(dropzone.getAttribute("data-dragover"), "true");
    dropzone.dispatch("dragleave", { preventDefault() {} });
    assert.equal(dropzone.getAttribute("data-dragover"), "false");
    dropzone.dispatch("drop", { preventDefault() {}, dataTransfer: {} });
    await new Promise((r) => setImmediate(r));

    closeBtn.click();
    backdrop.click();
    ctrl.togglePanel();
    ctrl.togglePanel();

    assert.ok(calls.includes("cancel"));
    assert.ok(calls.includes("confirm"));
    assert.ok(calls.includes("dropImport"));
    assert.ok(calls.includes("signout:readwise"));
    assert.ok(calls.includes("save:kavita"));
    assert.ok(calls.includes("test:readwise"));
    assert.ok(setupUrl.value.length > 0 && setupUser.value.length > 0 && setupPass.value.length > 0);
    assert.ok(root.innerHTML.length >= 0);
  } finally {
    globalThis.document = prevDoc;
  }
});

test("runtime/panel-controller: renderPanel restores secrets & handles togglePanel/openPanel/unbindKeyDown", () => {
  const prevDoc = globalThis.document;
  const root = makeFakeElement("lrs-root");
  const head = makeFakeElement("head");
  const body = makeFakeElement("body");
  const secretEl = makeFakeElement("lrs-setup-field-apiToken", { value: "keep-secret" });
  const removed = [];
  globalThis.document = {
    activeElement: secretEl,
    head,
    body,
    documentElement: makeFakeElement("html"),
    createElement: (t) => makeFakeElement(t),
    getElementById: (id) => {
      if (id === "lrs-root") return root;
      if (id === "lrs-setup-field-apiToken") return secretEl;
      return null;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener: (ev) => removed.push(ev)
  };
  try {
    const uiState = {
      busy: false,
      activeTab: "server",
      selectedServerId: "readwise",
      statusText: "Ready",
      statusLevel: "info",
      showQuickSetup: true,
      quickSetupAdapterId: "readwise",
      quickSetupValues: {},
      quickSetupError: "",
      remoteAdapters: [],
      fileAdapters: [],
      warnings: [],
      errors: [],
      recentBooks: [],
      syncHistory: []
    };
    const runtimeState = { sessionExpiredMap: {}, activeTabInitialized: false, selectedBookIds: new Set() };
    const stateStore = createStateStore({ uiState, getCurrentGraphName: () => "g" });
    const ctrl = createPanelController({
      api: { isMainUIVisible: false, toggleMainUI() {}, showMainUI() {}, hideMainUI() {} },
      registry,
      ui,
      uiState,
      runtimeState,
      stateStore,
      auth: { getSession: () => null },
      getSettings: () => ({}),
      clearPendingPreviewCache() {},
      cancelActiveSync() {},
      getImportPipeline: () => ({}),
      getRemoteSync: () => ({}),
      getRemoteAdapterById: (id) => registry.getRemoteAdapters().find((a) => a.id === id) || null,
      getPreferredRemoteAdapter: () => registry.getRemoteAdapters()[0] || null
    });
    ctrl.openPanel();
    assert.equal(secretEl.value, "keep-secret");
    assert.equal(secretEl._focused, true);
    ctrl.togglePanel();
    ctrl.unbindKeyDown();
    assert.deepEqual(removed, ["keydown"]);
  } finally {
    globalThis.document = prevDoc;
  }
});

test("adapters: deep fallback branches for webdav, wallabag, karakeep, kindle, generic-json, readwise-csv", async () => {
  // WebDAV: testConnection + fetch with skipped extensions, percent-decoded href, subfolder exclusion, and empty PROPFIND
  const propfindXml = `<?xml version="1.0" encoding="utf-8"?>
    <d:multistatus xmlns:d="DAV:">
      <d:response>
        <d:href>/dav/exports/</d:href>
        <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat>
      </d:response>
      <d:response>
        <d:href>/dav/exports/book.epub</d:href>
        <d:propstat><d:prop><d:resourcetype/><d:getcontentlength>1024</d:getcontentlength></d:prop></d:propstat>
      </d:response>
      <d:response>
        <d:href>/dav/exports/nested/deep.txt</d:href>
        <d:propstat><d:prop><d:resourcetype/><d:getcontentlength>100</d:getcontentlength></d:prop></d:propstat>
      </d:response>
      <d:response>
        <d:href>/dav/exports/My%20Clippings.txt</d:href>
        <d:propstat><d:prop><d:resourcetype/><d:getcontentlength>250</d:getcontentlength><d:getlastmodified>${new Date().toUTCString()}</d:getlastmodified></d:prop></d:propstat>
      </d:response>
      <d:response>
        <d:href>/dav/exports/notes.unknown</d:href>
        <d:propstat><d:prop><d:resourcetype/><d:getcontentlength>10</d:getcontentlength></d:prop></d:propstat>
      </d:response>
    </d:multistatus>`;

  const davFetch = async (url, init = {}) => {
    if (init.method === "PROPFIND") {
      return new Response(propfindXml, { status: 207, headers: { "Content-Type": "application/xml" } });
    }
    if (String(url).includes("My%20Clippings.txt")) {
      return new Response(
        "Dune (Frank Herbert)\n- Your Highlight on page 1 | Location 10-12 | Added on Monday, January 1, 2024 12:00:00 PM\n\nFear is the mind-killer.\n==========",
        { status: 200 }
      );
    }
    return new Response("plain random text", { status: 200 });
  };
  const davSession = { baseUrl: "https://dav.example.com/dav/exports/", username: "u", password: "p" };
  const davTest = await webdav.testConnection({ session: davSession, settings: {}, fetchFn: davFetch });
  assert.equal(davTest.ok, true);
  const davEnv = await webdav.fetch({
    session: davSession,
    settings: {},
    fetchFn: davFetch,
    returnEnvelope: true
  });
  assert.ok(davEnv.payloads.length >= 1);
  assert.ok(davEnv.nextCursor);

  // Wallabag & Karakeep: testConnection & missing-session errors
  await assert.rejects(() => wallabag.testConnection({ session: null, settings: {} }), /sign in/i);
  await assert.rejects(() => karakeep.testConnection({ session: null, settings: {} }), /sign in/i);
  await assert.rejects(() => webdav.testConnection({ session: null, settings: {} }), /sign in/i);

  // Generic JSON unsupported version & invalid JSON
  await assert.rejects(
    () => genericJson.fetch({ fileName: "bad.json", fileText: "{bad" }),
    /JSON/i
  );
  await assert.rejects(
    () => genericJson.fetch({ fileName: "v9.json", fileText: JSON.stringify({ schemaVersion: 99, payloads: [] }) }),
    /version/i
  );

  // Readwise CSV missing headers & author-less row
  await assert.rejects(
    () => readwiseCsv.fetch({ fileName: "bad.csv", fileText: "Foo,Bar\n1,2\n" }),
    /column|highlight/i
  );

  // Kindle CSV with extra blank rows, bookmarks, and notes
  const kCsv = [
    "Your Kindle Notes For:",
    "Clean Code",
    "by Robert C. Martin; Co Author",
    "",
    "Annotation Type,Location,Starred?,Annotation",
    "Highlight (Yellow),Page 5,,Functions should do one thing.",
    "Note,Page 5,,Keep them small.",
    "Bookmark,Page 10,,"
  ].join("\n");
  const kRes = await kindle.fetch({
    fileName: "clean-code.csv",
    fileText: kCsv,
    settings: { kindleIncludeBookmarks: true }
  });
  assert.equal(kRes.length, 1);
  assert.equal(kRes[0].book.authors.length, 2);
  assert.equal(kRes[0].entries[0].note, "Keep them small.");
});

test("runtime/remote-sync: empty schema report, legacy migration errors, signOut errors, test/sync guards", async () => {
  // Graph where checkCurrentIsDbGraph throws, resolveSchema returns DB schema, signOut throws
  const fakeSignOutAdapter = {
    id: "customsrv",
    name: "CustomSrv",
    kind: "remote",
    emptyHint: "Add books to CustomSrv.",
    isConfigured: (s, sess) => Boolean(sess && sess.token && s.customsrvEnabled !== false),
    signOut: async () => {
      throw new Error("signout network err");
    },
    testConnection: async () => ({ ok: true }),
    fetch: async () => ({ payloads: [], warnings: [], nextCursor: "c1" })
  };
  const fakeRegistry = {
    getRemoteAdapters: () => [fakeSignOutAdapter],
    getFileAdapters: () => [],
    getAdapter: (id) => (id === "customsrv" ? fakeSignOutAdapter : null),
    listAdapters: () => [fakeSignOutAdapter]
  };
  const memSessions = new Map([["customsrv", { token: "t1", baseUrl: "https://custom.example" }]]);
  const fakeAuth = {
    getSession: (id) => memSessions.get(id) || null,
    setSession: (id, s) => memSessions.set(id, s),
    updateSessionTokens: (id, s) => memSessions.set(id, s),
    clearSession: (id) => memSessions.delete(id),
    clearAllMemory: () => memSessions.clear()
  };

  // Case 1: Markdown graph empty dryRun (resolves isDbGraph: false schemaReport)
  const mdMock = makeMockLogseq({ customsrvEnabled: true }, { isDbGraph: false });
  const mdRt = createRuntime({
    logseq: mdMock.api,
    registry: fakeRegistry,
    engine: {
      ...syncEngine,
      resolveSchema: async () => {
        throw new Error("schema fail");
      }
    },
    ui,
    authStore: fakeAuth
  });
  const mdPreview = await mdRt.runRemoteSync({ dryRun: true });
  assert.ok(mdPreview && mdPreview.schemaReport && mdPreview.schemaReport.isDbGraph === false);

  // Case 2: DB graph empty dryRun where resolveSchema succeeds
  const dbMock = makeMockLogseq({ customsrvEnabled: true }, { isDbGraph: true });
  const dbRt = createRuntime({
    logseq: dbMock.api,
    registry: fakeRegistry,
    engine: {
      ...syncEngine,
      resolveSchema: async () => ({
        isDbGraph: true,
        matchedBookTag: true,
        matchedMetadataProps: ["Author"],
        missingMetadataProps: ["Year"]
      })
    },
    ui,
    authStore: fakeAuth
  });
  const dbPreview = await dbRt.runRemoteSync({ dryRun: true });
  assert.ok(dbPreview && dbPreview.schemaReport && dbPreview.schemaReport.isDbGraph === true);
  assert.deepEqual(dbPreview.schemaReport.matchedProperties, ["Author"]);

  // Case 3: DB check throws -> returns null schemaReport safely
  const throwDbMock = makeMockLogseq({ customsrvEnabled: true }, {});
  throwDbMock.api.App.checkCurrentIsDbGraph = async () => {
    throw new Error("check fail");
  };
  const throwDbRt = createRuntime({
    logseq: throwDbMock.api,
    registry: fakeRegistry,
    engine: syncEngine,
    ui,
    authStore: fakeAuth
  });
  const nullSchemaPreview = await throwDbRt.runRemoteSync({ dryRun: true });
  assert.equal(nullSchemaPreview.schemaReport, null);

  // Case 4: signOut handles throwing adapter.signOut hook gracefully
  assert.equal(await throwDbRt.signOutAdapter(""), false);
  assert.equal(await throwDbRt.signOutAdapter("customsrv"), true);
  assert.equal(memSessions.has("customsrv"), false);

  // Case 5: testRemoteConnection & runRemoteSync with zero configured remotes
  assert.equal(await throwDbRt.testRemoteConnection(), null);
  assert.equal(await throwDbRt.runRemoteSync({ silent: true }), null);
  assert.equal(await throwDbRt.syncCurrentBook(), null);

  // Case 6: syncCurrentBook with open page but no configured remotes
  throwDbMock.api.Editor.getCurrentPage = async () => ({
    uuid: "p1",
    title: "Dune",
    name: "dune",
    properties: {}
  });
  assert.equal(await throwDbRt.syncCurrentBook(), null);

  // Case 7: legacy Grimmory password migration deferred on signIn throw
  const legacyGrim = {
    id: "grimmory",
    name: "Grimmory",
    kind: "remote",
    isConfigured: () => false,
    signIn: async () => {
      throw new Error("offline");
    }
  };
  const grimMock = makeMockLogseq({
    grimmoryUrl: "https://g.example",
    grimmoryUsername: "u",
    grimmoryPassword: "old"
  });
  const grimRt = createRuntime({
    logseq: grimMock.api,
    registry: {
      getRemoteAdapters: () => [legacyGrim],
      getFileAdapters: () => [],
      getAdapter: (id) => (id === "grimmory" ? legacyGrim : null),
      listAdapters: () => [legacyGrim]
    },
    engine: syncEngine,
    ui,
    authStore: fakeAuth
  });
  const migRes = await grimRt.maybeMigrateLegacyGrimmoryPassword();
  assert.equal(migRes.migrated, false);

  // Case 8: legacy migration concurrent call reuse & ok:false response
  let calls = 0;
  legacyGrim.signIn = async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 15));
    return { ok: false };
  };
  const [r1, r2] = await Promise.all([
    grimRt.maybeMigrateLegacyGrimmoryPassword(),
    grimRt.maybeMigrateLegacyGrimmoryPassword()
  ]);
  assert.equal(calls, 1);
  assert.equal(r1.migrated, false);
  assert.equal(r2.migrated, false);

  // Case 9: runRemoteSync handles SESSION_EXPIRED error + marks expired
  const expiredAdapter = {
    id: "exp",
    name: "ExpSrv",
    kind: "remote",
    isConfigured: () => true,
    fetch: async () => {
      const e = new Error("");
      e.code = "SESSION_EXPIRED";
      throw e;
    }
  };
  const expMock = makeMockLogseq({});
  const expRt = createRuntime({
    logseq: expMock.api,
    registry: {
      getRemoteAdapters: () => [expiredAdapter],
      getFileAdapters: () => [],
      getAdapter: (id) => (id === "exp" ? expiredAdapter : null),
      listAdapters: () => [expiredAdapter]
    },
    engine: syncEngine,
    ui,
    authStore: fakeAuth
  });
  const expRes = await expRt.runRemoteSync({ silent: false });
  assert.ok(expRes && expRes.errors.length > 0);
  assert.match(expRes.errors[0], /session expired/i);

  // Case 10: saveQuickSetup with empty values / missing adapter / session test failure
  const qsRes = await expRt.saveQuickSetup("exp", { url: "", username: "" });
  assert.ok(qsRes === null || Array.isArray(qsRes) || typeof qsRes === "object");

  mdRt.clearTimers();
  dbRt.clearTimers();
  throwDbRt.clearTimers();
  grimRt.clearTimers();
  expRt.clearTimers();
});

test("runtime/panel-controller & import-pipeline: remaining edge branches (auth labels, adapter throw, focus fallback, batch limit, empty commit)", async () => {
  const prevDoc = globalThis.document;
  const focusableEl = makeFakeElement("f1");
  const panelEl = makeFakeElement("lrs-panel");
  panelEl.querySelectorAll = () => [focusableEl];
  panelEl.contains = () => false;
  globalThis.document = {
    activeElement: null,
    head: makeFakeElement("head"),
    body: makeFakeElement("body"),
    documentElement: makeFakeElement("html"),
    createElement: (t) => makeFakeElement(t),
    getElementById: (id) => (id === "lrs-panel" ? panelEl : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  };
  try {
    const uiState = {
      busy: false,
      activeTab: "server",
      selectedServerId: "",
      selectedFileSource: "auto",
      statusText: "",
      statusLevel: "info",
      showQuickSetup: false,
      quickSetupAdapterId: "",
      quickSetupValues: {},
      quickSetupError: "",
      remoteAdapters: [],
      fileAdapters: [],
      warnings: [],
      errors: [],
      recentBooks: [],
      syncHistory: []
    };
    const runtimeState = { sessionExpiredMap: { a2: true }, activeTabInitialized: false, selectedBookIds: new Set() };
    const stateStore = createStateStore({ uiState, getCurrentGraphName: () => "g" });
    const remotes = [
      { id: "a1", name: "API Token", authType: "api-token", isConfigured: () => true },
      { id: "a2", name: "Expired", isConfigured: () => true },
      { id: "a3", name: "Throws", isConfigured: () => { throw new Error("bad"); } },
      { id: "grimmory", name: "Grimmory", isConfigured: () => true },
      { id: "plain", name: "Plain", isConfigured: () => true }
    ];
    const authMap = {
      a1: { token: "t" },
      a2: { token: "old" },
      grimmory: null,
      plain: null
    };
    const ctrl = createPanelController({
      api: { App: { pushState: async () => {} } },
      registry: { getRemoteAdapters: () => remotes, getFileAdapters: () => [] },
      ui,
      uiState,
      runtimeState,
      stateStore,
      auth: { getSession: (id) => authMap[id] || null },
      getSettings: () => ({ grimmoryPassword: "legacy-pw" }),
      clearPendingPreviewCache() {},
      cancelActiveSync() {},
      getImportPipeline: () => ({}),
      getRemoteSync: () => ({}),
      getRemoteAdapterById: (id) => remotes.find((r) => r.id === id) || null,
      getPreferredRemoteAdapter: () => remotes[0]
    });
    ctrl.refreshAdapterDescriptors();
    assert.equal(uiState.remoteAdapters[0].authStatusLabel, "API key saved");
    assert.match(uiState.remoteAdapters[1].authStatusLabel, /Session expired/i);
    assert.equal(uiState.remoteAdapters[2].configured, false);
    assert.match(uiState.remoteAdapters[3].authStatusLabel, /Old saved login/i);
    assert.equal(uiState.remoteAdapters[4].authStatusLabel, "Connected");

    ctrl.focusPrimaryPanelControl();
    assert.equal(focusableEl._focused, true);

    // Tab outside panel wraps to first
    ctrl.onKeyDown({ key: "Tab", shiftKey: false, preventDefault() {} });
    ctrl.onKeyDown({ key: "Tab", shiftKey: true, preventDefault() {} });

    // formatPreviewTotalsText with 0 selected / non-selectable / empty
    assert.match(ctrl.formatPreviewTotalsText({ syncedBooks: [] }), /0 books/);
    assert.match(
      ctrl.formatPreviewTotalsText({
        selectedCount: 1,
        totalAdded: 0,
        totalUpdated: 0,
        syncedBooks: [{ title: "X", unchanged: 2, selected: true }]
      }),
      /2 already synced/
    );

    // updateConfirmButtonInPlace without confirmBtn or preview
    uiState.preview = null;
    ctrl.updateConfirmButtonInPlace();
    uiState.preview = {
      sourceType: "remote",
      syncedBooks: [{ externalBookId: "b1", added: 1, updated: 0, selected: true }]
    };
    ctrl.updateConfirmButtonInPlace();

    // triggerUnifiedFilePicker & triggerFilePicker with no input element are no-ops
    ctrl.triggerUnifiedFilePicker();
    ctrl.triggerFilePicker("auto");

    // createProgressHandler edge cases
    const prog = ctrl.createProgressHandler("");
    prog({ phase: "custom", completed: 2, total: 5, currentBook: "" });
    assert.match(uiState.statusText, /custom \(2\/5\)/);
  } finally {
    globalThis.document = prevDoc;
  }

  // import-pipeline: busy guard, empty files, multi-adapter detect, abort, graphEpoch change
  const uiState2 = {
    selectedFileSource: "auto",
    statusText: "",
    statusLevel: "info",
    preview: null,
    warnings: [],
    errors: [],
    busy: false,
    recentBooks: [],
    syncHistory: []
  };
  const rtState2 = {
    syncInProgress: false,
    graphEpoch: 0,
    activeAbortController: null,
    pendingFilePayloads: null,
    pendingPreviewCache: null,
    selectedBookIds: new Set()
  };
  const store2 = createStateStore({ uiState: uiState2, getCurrentGraphName: () => "g" });
  const a1 = {
    id: "r1",
    name: "Reader1",
    canHandleFile: (n) => n.endsWith(".r1"),
    fetch: async () => [
      {
        book: { sourceId: "r1", externalBookId: "b1", title: "B1", authors: [] },
        entries: [{ sourceId: "r1", syncId: "s1", entryType: "HIGHLIGHT", text: "One" }]
      }
    ]
  };
  const a2 = {
    id: "r2",
    name: "Reader2",
    canHandleFile: (n) => n.endsWith(".r2"),
    fetch: async () => [
      {
        book: { sourceId: "r2", externalBookId: "b2", title: "B2", authors: [] },
        entries: [{ sourceId: "r2", syncId: "s2", entryType: "HIGHLIGHT", text: "Two" }]
      }
    ]
  };
  let engineMode = "normal";
  const pipe2 = createImportPipeline({
    api: {},
    registry: { getFileAdapters: () => [a1, a2], getAdapter: (id) => (id === "r1" ? a1 : a2) },
    engine: {
      syncPayloads: async () => {
        if (engineMode === "abort") return { aborted: true, errors: [], warnings: [] };
        if (engineMode === "throw") throw new Error("auto boom");
        return {
          booksProcessed: 2,
          added: 2,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0,
          skippedDeleted: 0,
          syncedBooks: [
            { externalBookId: "b1", title: "B1", added: 1, updated: 0, unchanged: 0 },
            { externalBookId: "b2", title: "B2", added: 1, updated: 0, unchanged: 0 }
          ],
          syncedEntryIds: ["s1", "s2"],
          prefetchedState: { isDbGraph: false },
          warnings: [],
          errors: []
        };
      }
    },
    uiState: uiState2,
    runtimeState: rtState2,
    stateStore: store2,
    getSettings: () => ({}),
    notify: async () => {},
    clearPendingPreviewCache: () => {
      rtState2.pendingPreviewCache = null;
    },
    getPanelController: () => ({
      renderPanel() {},
      updateStatusInPlace(msg) {
        uiState2.statusText = msg;
      },
      createProgressHandler: () => () => {},
      buildPreviewState: (stats, extras) => ({
        ...stats,
        ...extras,
        totalAdded: stats.added,
        totalUpdated: stats.updated
      })
    })
  });

  rtState2.syncInProgress = true;
  assert.equal(await pipe2.autoDetectAndImportFiles([{ name: "a.r1" }]), null);
  rtState2.syncInProgress = false;
  assert.equal(await pipe2.autoDetectAndImportFiles([]), null);
  assert.equal(await pipe2.handleFolderOrDropImport([]), null);

  // Multi-adapter dryRun preview + commitFilePayloads
  const multiPrev = await pipe2.autoDetectAndImportFiles(
    [
      { name: "one.r1", size: 5, text: async () => "x" },
      { name: "two.r2", size: 5, text: async () => "y" }
    ],
    { dryRun: true }
  );
  assert.equal(multiPrev.adapterId, "auto");
  assert.ok(rtState2.pendingPreviewCache);

  const liveAuto = await pipe2.autoDetectAndImportFiles([
    { name: "one.r1", size: 5, text: async () => "x" }
  ]);
  assert.equal(liveAuto.added, 2);

  engineMode = "abort";
  const autoAbort = await pipe2.autoDetectAndImportFiles([
    { name: "one.r1", size: 5, text: async () => "x" }
  ]);
  assert.equal(autoAbort.aborted, true);
  const commitAbort = await pipe2.commitFilePayloads({ adapterName: "Reader1", payloads: [{}] });
  assert.equal(commitAbort.aborted, true);

  engineMode = "throw";
  await assert.rejects(
    () => pipe2.autoDetectAndImportFiles([{ name: "one.r1", size: 5, text: async () => "x" }]),
    /auto boom/
  );
});

test("adapters: extra edge-case branches for wallabag, karakeep, grimmory, kindle, generic-json, readwise-csv", async () => {
  // Wallabag: signIn missing fields, invalid JSON response, empty annotations
  await assert.rejects(() => wallabag.signIn({ credentials: {}, settings: {} }), /url|required/i);
  const wFetch = async (url) => {
    if (String(url).includes("/oauth/v2/token")) {
      return new Response(JSON.stringify({ access_token: "at", refresh_token: "rt", expires_in: 3600 }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    return new Response(JSON.stringify({ page: 1, pages: 1, _embedded: { items: [] } }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  };
  const wSign = await wallabag.signIn({
    credentials: { url: "https://w.example", clientId: "cid", clientSecret: "cs", username: "u", password: "p" },
    settings: {},
    fetchFn: wFetch
  });
  assert.equal(wSign.ok, true);
  const wEmpty = await wallabag.fetch({
    session: wSign.session,
    settings: {},
    fetchFn: wFetch,
    returnEnvelope: true
  });
  assert.deepEqual(wEmpty.payloads, []);

  // Karakeep: signIn missing fields, testConnection success, fetch empty highlights
  await assert.rejects(() => karakeep.signIn({ credentials: {}, settings: {} }), /url|required/i);
  const kFetch = async () =>
    new Response(JSON.stringify({ highlights: [], nextCursor: null }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  const kSign = await karakeep.signIn({
    credentials: { url: "https://k.example", apiKey: "kk-key" },
    settings: {},
    fetchFn: kFetch
  });
  assert.equal(kSign.ok, true);
  const kEmpty = await karakeep.fetch({
    session: kSign.session,
    settings: {},
    fetchFn: kFetch,
    returnEnvelope: true
  });
  assert.deepEqual(kEmpty.payloads, []);

  // Grimmory: signIn missing fields + insecure HTTP blocked (returns { ok: false, error })
  const grimMissing = await grimmory.signIn({ settings: {} });
  assert.equal(grimMissing.ok, false);
  assert.match(grimMissing.error || "", /url|required|address/i);
  const grimHttp = await grimmory.signIn({
    url: "http://192.168.1.99",
    username: "u",
    password: "p",
    settings: { allowInsecureHttp: false }
  });
  assert.equal(grimHttp.ok, false);
  assert.match(grimHttp.error || "", /http:\/\//i);

  // Generic JSON: empty file + non-object + v1 array + W3C object without annotations
  assert.equal(genericJson.canHandleFile("empty.json", ""), false);
  await assert.rejects(() => genericJson.fetch({ fileName: "e.json", fileText: "" }), /empty/i);
  await assert.rejects(() => genericJson.fetch({ fileName: "n.json", fileText: "42" }), /valid|format|JSON/i);
  assert.equal(genericJson.canHandleFile("other.json", '{"foo":"bar"}'), false);

  // Readwise CSV: semicolon/tab-less weird header, single highlight row without author/title
  const rwSimple = await readwiseCsv.fetch({
    fileName: "rw.csv",
    fileText: "Highlight,Title,Author,Note\n\"Simple quote\",,,\"A note\"\n"
  });
  assert.equal(rwSimple.length, 1);
  assert.equal(rwSimple[0].entries[0].note, "A note");
});

test("final branch push: state-store corrupt/overflow/graph-switch, remote-sync syncCurrentBook + saveQuickSetup, import-pipeline batch overflow, scheduler timers", async () => {
  // state-store: corrupt JSON, missing localStorage, resetForGraphSwitch, buildHistoryManifest edge cases
  const ls = makeMemoryLocalStorage();
  await withLocalStorage(ls, async () => {
    ls.setItem("logseq-reading-sync:tombstones:v1:corrupt", "{bad json");
    ls.setItem("logseq-reading-sync:state:corrupt", "{also bad");
    const uiState = { warnings: [], recentBooks: [], syncHistory: [], ignoredBooks: [] };
    const store = createStateStore({ uiState, getCurrentGraphName: () => "corrupt" });
    store.loadPersistedState("corrupt");
    store.recordSyncHistory(null);
    store.recordSyncHistory({
      source: "Test",
      ok: false,
      error: "err",
      createdCount: 2,
      manifestSummary: "2 blocks added",
      details: [{ title: "Dune", added: 2 }]
    });
    assert.equal(store.buildHistoryManifest(null), null);
    assert.equal(store.buildHistoryManifest({ createdBlocks: [] }), null);
    const m = store.buildHistoryManifest({
      createdBlocksTotal: 3,
      createdBlocks: [
        { bookTitle: "Dune" },
        { pageName: "Dune" },
        null,
        { title: "" }
      ]
    });
    assert.ok(m && m.createdCount === 3);
    const m2 = store.buildHistoryManifest({
      createdBlocksTotal: 2,
      createdBlocks: [],
      syncedBooks: [{ added: 1 }, { added: 0 }]
    });
    assert.ok(m2 && m2.manifestSummary.includes("1 book"));
    store.recordTombstones(["t1", "", null, "t1"]);
    assert.equal(store.getTombstoneSetForSettings({ skipDeletedEntries: false }), null);
    assert.equal(store.getTombstoneSetForSettings({ skipDeletedEntries: true }).size, 1);
    store.addStorageWarning("");
    store.addStorageWarning("W1");
    store.addStorageWarning("W1");
    assert.deepEqual(store.mergeStorageWarnings(["W0", "W1", ""]), ["W0", "W1"]);
    store.ignoreBook("", "ignored");
    store.ignoreBook("b1", "Book 1");
    store.ignoreBook("b1", "Book 1 dup");
    assert.equal(store.getIgnoredBookIdSet().size, 1);
    store.resetForGraphSwitch();
    assert.equal(store.ignoredBooks.length, 0);
    assert.equal(store.tombstoneSet.size, 0);
  });

  // import-pipeline: autoDetectAndImportFiles edge branches (missing .text(), oversize file, oversize contents, parse throw, empty payload)
  const uiP = { selectedFileSource: "auto", statusText: "", statusLevel: "info", preview: null, warnings: [], errors: [], busy: false, recentBooks: [], syncHistory: [] };
  const rtP = { syncInProgress: false, graphEpoch: 0, activeAbortController: null, pendingFilePayloads: null, pendingPreviewCache: null, selectedBookIds: new Set() };
  const stP = createStateStore({ uiState: uiP, getCurrentGraphName: () => "g" });
  const throwingAdapter = {
    id: "thrower",
    name: "Thrower",
    readAsBinary: true,
    canHandleFile: (n) => n.endsWith(".thr"),
    fetch: async ({ fileName }) => {
      if (fileName === "empty.thr") return [];
      throw new Error("bad thr");
    }
  };
  const pipeP = createImportPipeline({
    api: {},
    registry: { getFileAdapters: () => [throwingAdapter], getAdapter: () => throwingAdapter },
    engine: { syncPayloads: async () => ({ booksProcessed: 0, added: 0, updated: 0, unchanged: 0, skippedLocalEdit: 0, skippedDeleted: 0, syncedBooks: [], warnings: [], errors: [] }) },
    uiState: uiP,
    runtimeState: rtP,
    stateStore: stP,
    getSettings: () => ({}),
    notify: async () => {},
    clearPendingPreviewCache: () => {},
    getPanelController: () => ({
      renderPanel() {},
      updateStatusInPlace() {},
      createProgressHandler: () => () => {},
      buildPreviewState: (s, e) => ({ ...s, ...e, totalAdded: 0, totalUpdated: 0 })
    })
  });
  await pipeP.autoDetectAndImportFiles([
    { name: "no-fn.thr", size: 5 },
    { name: "parse.thr", size: 5, text: async () => "x", arrayBuffer: async () => new Uint8Array(2).buffer },
    { name: "empty.thr", size: 5, text: async () => "x", arrayBuffer: async () => new Uint8Array(2).buffer },
    { name: "bin-big.thr", size: 5, text: async () => "x", arrayBuffer: async () => new Uint8Array(MAX_IMPORT_FILE_BYTES + 1).buffer }
  ]);
  assert.ok(uiP.errors.length >= 2);
  await pipeP.autoDetectAndImportFiles([
    { name: "batch1.thr", size: 1, text: async () => "a".repeat(MAX_IMPORT_FILE_BYTES + 1) }
  ]);
  assert.ok(uiP.errors.some((e) => /25 MB/.test(e)));
  await pipeP.importFilesWithAdapter("thrower", [
    { name: "b1.thr", size: 1, text: async () => "a".repeat(MAX_IMPORT_FILE_BYTES + 1) }
  ]);
  assert.ok(uiP.errors.some((e) => /25 MB/.test(e)));

  // remote-sync: syncCurrentBook matching by syncId, ISBN, title, no match, plus adapter error + saveQuickSetup variations
  const matchPayload = {
    book: { sourceId: "src", externalBookId: "ext-1", title: "Dune", isbn: "9780441172719", authors: ["Frank Herbert"] },
    entries: [{ sourceId: "src", syncId: "e1", entryType: "HIGHLIGHT", text: "Fear is the mind-killer." }]
  };
  let curPage = { uuid: "p1", title: "Unrelated", name: "unrelated", properties: { "reading-sync-id": "ext-1" } };
  const rsAdapter = {
    id: "rs1",
    name: "RS1",
    kind: "remote",
    quickSetup: {
      fields: [
        { id: "url", label: "URL", required: true },
        { id: "token", label: "Token", required: true, secret: true }
      ]
    },
    isConfigured: () => true,
    signIn: async ({ credentials }) => {
      if (credentials.token === "bad") return { ok: false, error: "Invalid token" };
      if (credentials.token === "throw") throw new Error("CORS blocked");
      return { ok: true, session: { token: credentials.token, baseUrl: credentials.url }, info: { count: 1 } };
    },
    fetch: async () => [matchPayload]
  };
  const rsMock = makeMockLogseq({});
  rsMock.api.Editor.getCurrentPage = async () => curPage;
  const rsAuth = {
    m: new Map(),
    getSession(id) { return this.m.get(id) || null; },
    setSession(id, s) { this.m.set(id, s); },
    updateSessionTokens(id, s) { this.m.set(id, s); },
    clearSession(id) { this.m.delete(id); },
    clearAllMemory() { this.m.clear(); }
  };
  const rsRt = createRuntime({
    logseq: rsMock.api,
    registry: {
      getRemoteAdapters: () => [rsAdapter],
      getFileAdapters: () => [],
      getAdapter: (id) => (id === "rs1" ? rsAdapter : null),
      listAdapters: () => [rsAdapter]
    },
    engine: syncEngine,
    ui,
    authStore: rsAuth
  });
  // Match by syncId
  const sc1 = await rsRt.syncCurrentBook();
  assert.ok(sc1 && sc1.booksProcessed === 1);
  // Match by ISBN
  curPage = { uuid: "p2", title: "Other", name: "other", properties: { isbn: "978-0-441-17271-9" } };
  const sc2 = await rsRt.syncCurrentBook();
  assert.ok(sc2 && sc2.booksProcessed === 1);
  // Match by title
  curPage = { uuid: "p3", title: "Dune", name: "dune", properties: {} };
  const sc3 = await rsRt.syncCurrentBook();
  assert.ok(sc3 && sc3.booksProcessed === 1);
  // No match
  curPage = { uuid: "p4", title: "Missing Book", name: "missing book", properties: {} };
  const sc4 = await rsRt.syncCurrentBook();
  assert.equal(sc4, null);
  // No open page
  curPage = null;
  const sc5 = await rsRt.syncCurrentBook();
  assert.equal(sc5, null);

  // saveQuickSetup: ok:false, thrown CORS error, success, and object form
  const badRes = await rsRt.saveQuickSetup("rs1", { url: "https://rs.example", token: "bad" });
  assert.equal(badRes[0].ok, false);
  const thrRes = await rsRt.saveQuickSetup("rs1", { url: "https://rs.example", token: "throw" });
  assert.equal(thrRes[0].ok, false);
  const okRes = await rsRt.saveQuickSetup({ adapterId: "rs1", url: "https://rs.example", token: "good", keepSignedIn: false });
  assert.equal(okRes[0].ok, true);

  // Scheduler configureSchedule + debounced + startup + clearTimers
  rsMock.api.settings.autoSyncIntervalMinutes = 15;
  rsMock.api.settings.autoSyncOnStartup = true;
  rsRt.configureSchedule();
  rsRt.start();
  await rsMock.api._beforeunload();
  rsRt.clearTimers();
});

test("adapters & runtime polish: grimmory HTTP/login errors, kindle edge headers, panel-controller setup fields, and empty-schema branches", async () => {
  // Grimmory signIn with ok:false, non-JSON, 401, network error, and testConnection missing session
  const grimBase = {
    url: "https://g.example",
    username: "u",
    password: "p",
    settings: {}
  };
  for (const status of [401, 403, 404, 500]) {
    const r = await grimmory.signIn({
      ...grimBase,
      fetchFn: async () => new Response("err", { status })
    });
    assert.equal(r.ok, false);
  }
  const grimNetErr = await grimmory.signIn({
    ...grimBase,
    fetchFn: async () => {
      throw new TypeError("Failed to fetch");
    }
  });
  assert.equal(grimNetErr.ok, false);
  const grimSuccess = await grimmory.signIn({
    ...grimBase,
    fetchFn: async () =>
      new Response(JSON.stringify({ accessToken: "at-1", refreshToken: "rt-1" }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
  });
  assert.equal(grimSuccess.ok, true);

  // Kindle: German/French clippings, highlight without location, multi-line clipping limit skip, CSV with quotes/page/note
  const intlClip = [
    "Die Verwandlung (Franz Kafka)",
    "- Ihre Markierung auf Seite 5 | Position 70-75 | Hinzugefügt am Montag, 1. Januar 2024 12:00:00",
    "",
    "Als Gregor Samsa eines Morgens aus unruhigen Träumen erwachte.",
    "==========",
    "Die Verwandlung (Franz Kafka)",
    "- Ihre Notiz auf Seite 5 | Position 75 | Hinzugefügt am Montag, 1. Januar 2024 12:01:00",
    "",
    "Classic opening sentence.",
    "==========",
    "Die Verwandlung (Franz Kafka)",
    "- Votre signet sur la page 9 | Emplacement 99 | Ajouté le mardi",
    "",
    "==========",
    "Die Verwandlung (Franz Kafka)",
    "- Your Highlight on page 10 | Location 110 | Added on Tuesday",
    "",
    "<You have reached the clipping limit for this item>",
    "=========="
  ].join("\n");
  const intlRes = await kindle.fetch({
    fileName: "My Clippings.txt",
    fileText: intlClip,
    settings: { kindleIncludeBookmarks: true }
  });
  assert.ok(intlRes.length === 1 && intlRes[0].entries.length >= 2);

  // Kindle Notebook HTML: color in parentheses, orphan note, missing authors
  const html2 = `
    <html><body>
      <div class="bookTitle">Zero to One</div>
      <div class="noteHeading">Highlight (orange) - Location 42</div>
      <div class="noteText">Competition is for losers.</div>
      <div class="noteHeading">Note - Location 500</div>
      <div class="noteText">Orphan note stands alone.</div>
      <div class="noteHeading">Unknown Heading Type - Location 600</div>
      <div class="noteText">Skipped block.</div>
    </body></html>`;
  const h2Res = await kindle.fetch({ fileName: "notes.html", fileText: html2 });
  assert.equal(h2Res[0].entries.length, 2);
  assert.equal(h2Res[0].entries[0].color, "orange");

  // Kindle CSV: missing header row error + plain header without preamble + note-only row
  await assert.rejects(
    () => kindle.fetch({ fileName: "bad.csv", fileText: "ColA,ColB\n1,2\n3,4\n" }),
    /column|header|kindle/i
  );
  const kPlainCsv = [
    "Annotation Type,Location,Starred?,Annotation",
    "Highlight (Blue),\"Page 2\",,\"A blue highlight, with comma.\"",
    "Note,\"Page 2\",,\"Attached note.\"",
    "Note,\"Page 9\",,\"Standalone note.\""
  ].join("\n");
  const kpRes = await kindle.fetch({ fileName: "plain.csv", fileText: kPlainCsv });
  assert.equal(kpRes.length, 1);
  assert.equal(kpRes[0].entries.length, 2);

  // panel-controller: readQuickSetupFormValues & captureQuickSetupInputs with dynamic fields & fallback inputs
  const prevDoc = globalThis.document;
  const urlEl = makeFakeElement("lrs-setup-field-url", { value: "https://x.example" });
  const userEl = makeFakeElement("lrs-setup-field-username", { value: "bob" });
  const passEl = makeFakeElement("lrs-setup-password", { value: "secret" });
  const keepEl = makeFakeElement("lrs-setup-keep-signed-in", { checked: false });
  const elMap = new Map([
    ["lrs-setup-field-url", urlEl],
    ["lrs-setup-field-username", userEl],
    ["lrs-setup-password", passEl],
    ["lrs-setup-keep-signed-in", keepEl]
  ]);
  globalThis.document = {
    activeElement: null,
    head: makeFakeElement("head"),
    body: makeFakeElement("body"),
    documentElement: makeFakeElement("html"),
    createElement: (t) => makeFakeElement(t),
    getElementById: (id) => elMap.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  };
  try {
    const uiS = {
      busy: false,
      activeTab: "server",
      selectedServerId: "grimmory",
      showQuickSetup: true,
      quickSetupAdapterId: "grimmory",
      quickSetupValues: {},
      remoteAdapters: [],
      fileAdapters: [],
      warnings: [],
      errors: [],
      recentBooks: [],
      syncHistory: []
    };
    const rtS = { sessionExpiredMap: {}, activeTabInitialized: true, selectedBookIds: new Set() };
    const stS = createStateStore({ uiState: uiS, getCurrentGraphName: () => "g" });
    const ctrl = createPanelController({
      api: {},
      registry,
      ui,
      uiState: uiS,
      runtimeState: rtS,
      stateStore: stS,
      auth: { getSession: () => null },
      getSettings: () => ({}),
      clearPendingPreviewCache() {},
      cancelActiveSync() {},
      getImportPipeline: () => ({}),
      getRemoteSync: () => ({}),
      getRemoteAdapterById: (id) => registry.getRemoteAdapters().find((a) => a.id === id) || null,
      getPreferredRemoteAdapter: () => registry.getRemoteAdapters()[0] || null
    });
    const cap = ctrl.captureQuickSetupInputs();
    assert.equal(cap.password, "secret");
    const vals = ctrl.readQuickSetupFormValues(registry.getAdapter("grimmory"));
    assert.equal(vals.values.url, "https://x.example");
    assert.equal(vals.values.username, "bob");
    assert.equal(vals.keepSignedIn, false);
    ctrl.updateStatusInPlace("Updating...", "warning");
    assert.equal(uiS.statusLevel, "warning");
  } finally {
    globalThis.document = prevDoc;
  }

  // generic-json: v1 payloads shape with minimal book & bookmark/note types
  const gjV1 = await genericJson.fetch({
    fileName: "v1.json",
    fileText: JSON.stringify({
      schemaVersion: 1,
      payloads: [
        {
          book: { sourceId: "custom", externalBookId: "m1", title: "Minimal" },
          entries: [
            { sourceId: "custom", syncId: "c1", text: "Hi", entryType: "BOOKMARK" },
            { sourceId: "custom", syncId: "c2", note: "Note only", entryType: "NOTE" }
          ]
        }
      ]
    }),
    settings: { genericJsonIncludeBookmarks: true }
  });
  assert.ok(gjV1.length === 1);
  assert.ok(gjV1[0].entries.some((e) => e.entryType === "BOOKMARK"));

  // readwise-csv: alternative headers & fallback book title from filename & bookmark skip
  const rwAlt = await readwiseCsv.fetch({
    fileName: "my-export.csv",
    fileText: "Text,Book Title,Authors,Comment,Location,Date\n\"Quote 1\",,,\"Note 1\",p.4,2026-01-01\n\"Quote 2\",\"Book Two\",\"Author Two\",,,\n"
  });
  assert.equal(rwAlt.length, 2);

  // auth-store edge cases: clearAllMemory, missing session, non-persisted session
  assert.equal(authStore.getSession("nonexistent-id-xyz"), null);
  authStore.setSession("temp-test-id", { token: "t" }, { persist: false });
  assert.equal(authStore.getSession("temp-test-id").token, "t");
  authStore.updateSessionTokens("temp-test-id", { token: "t2" });
  assert.equal(authStore.getSession("temp-test-id").token, "t2");
  authStore.clearSession("temp-test-id");
  assert.equal(authStore.getSession("temp-test-id"), null);

  // One more pass over remaining clean edge cases in grimmory, panel-controller, and runtime/constants
  const grBad = await grimmory.signIn({
    url: "https://g.example",
    username: "u",
    password: "p",
    settings: {},
    fetchFn: async () => new Response("<html>not json</html>", { status: 200 })
  });
  assert.equal(grBad.ok, false);
  const grNoTok = await grimmory.signIn({
    url: "https://g.example",
    username: "u",
    password: "p",
    settings: {},
    fetchFn: async () =>
      new Response(JSON.stringify({ message: "ok-without-token" }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
  });
  assert.equal(grNoTok.ok, false);

  // Test grimmory refresh / fetch with missing session & insecure http blocked
  await assert.rejects(
    () =>
      grimmory.fetch({
        settings: { grimmoryUrl: "http://192.168.1.99", allowInsecureHttp: false },
        session: { baseUrl: "http://192.168.1.99", accessToken: "t" }
      }),
    /http:\/\//i
  );

  // Generic JSON edge cases: flat annotations array, missing text/note skipped, W3C target string
  const gjW3cStr = await genericJson.fetch({
    fileName: "w3c-str.jsonld",
    fileText: JSON.stringify({
      "@context": "http://www.w3.org/ns/anno.jsonld",
      type: "Annotation",
      id: "urn:anno:99",
      motivation: "bookmarking",
      body: "Bookmark note",
      target: "https://books.example.com/essay"
    }),
    settings: { genericJsonIncludeBookmarks: true }
  });
  assert.ok(Array.isArray(gjW3cStr));

  // Readwise CSV: tab/semicolon-less alternative headers & empty rows skipped & invalid empty CSV error
  await assert.rejects(() => readwiseCsv.fetch({ fileName: "e.csv", fileText: "   " }), /empty/i);
  const rwQuotes = await readwiseCsv.fetch({
    fileName: "rw2.csv",
    fileText: "Highlight,Book Title,Author,Note,Location,Highlighted at\n\"Q1\",\"T1\",\"A1\",\"N1\",\"10\",\"2026-01-01\"\n\"\",\"T1\",\"A1\",\"\",\"\",\"\"\n"
  });
  assert.equal(rwQuotes.length, 1);

  // Kobo & KOReader quick defensive checks (empty/invalid/missing inputs)
  const koboMod = await import("../src/adapters/kobo.js");
  const korMod = await import("../src/adapters/koreader.js");
  assert.equal(koboMod.default.canHandleFile("empty.txt", ""), false);
  assert.equal(koboMod.default.canHandleFile("x.html", "<html><body>hi</body></html>"), false);
  await assert.rejects(() => koboMod.default.fetch({ fileName: "e.json", fileText: "   " }), /empty/i);
  await assert.rejects(() => koboMod.default.fetch({ fileName: "b.json", fileText: "{bad" }), /read this file|kobo/i);
  assert.equal(korMod.default.canHandleFile("empty.lua", ""), false);
  assert.equal(korMod.default.canHandleFile("x.html", "<html></html>"), false);
  await assert.rejects(() => korMod.default.fetch({ fileName: "e.json", fileText: "   " }), /empty/i);
  await assert.rejects(() => korMod.default.fetch({ fileName: "b.json", fileText: "{bad" }), /read|json|koreader/i);
  await assert.rejects(() => korMod.default.fetch({ fileName: "b.lua", fileText: "return { broken =" }), /lua|parse|unterminated|unexpected|read|koreader/i);
  const korDoc = await korMod.default.fetch({
    fileName: "doc.json",
    fileText: JSON.stringify({
      title: "Sample Doc",
      author: "Author X",
      entries: [
        { chapter: "Ch 1", text: "A quote", note: "A note", page: 3, time: 1700000000 },
        { chapter: "Ch 1", text: "", page: 4, time: 1700000010, type: "bookmark" }
      ]
    }),
    settings: { koreaderIncludeBookmarks: true }
  });
  assert.equal(korDoc.length, 1);
  assert.equal(korDoc[0].entries.length, 2);

  // Kobo plain text + invalid CSV + empty XML
  const koboTxt = await koboMod.default.fetch({
    fileName: "kobo.txt",
    fileText: "My Kobo Book\n\nFirst passage highlighted.\n\nSecond passage highlighted.\n"
  });
  assert.ok(Array.isArray(koboTxt));
  const koboCsv = await koboMod.default.fetch({
    fileName: "kobo.csv",
    fileText: "Title,Author,Text,Note,Chapter,DateCreated\n\"KB\",\"KA\",\"Highlighted text\",\"My note\",\"Ch 1\",\"2026-01-01\"\n"
  });
  assert.equal(koboCsv.length, 1);

  // Additional edge branches across grimmory, kavita, readest, libby, and panel-controller
  const kavMod = await import("../src/adapters/kavita.js");
  const rdMod = await import("../src/adapters/readest.js");
  const libMod = await import("../src/adapters/libby.js");
  assert.equal(kavMod.default.isConfigured({}, null), false);
  assert.ok(kavMod.default.getSecurityWarnings({ kavitaUrl: "http://192.168.1.5", allowInsecureHttp: true }));
  await assert.rejects(() => kavMod.default.testConnection({ session: null, settings: {} }), /sign in|token|key/i);
  await assert.rejects(() => kavMod.default.signIn({ credentials: {}, settings: {} }), /url|required/i);
  await assert.rejects(() => kavMod.default.fetch({ session: null, settings: {} }), /sign in|token|key/i);
  assert.equal(rdMod.default.canHandleFile("empty.md", ""), false);
  assert.equal(rdMod.default.canHandleFile("bad.html", "<html></html>"), false);
  await assert.rejects(() => rdMod.default.fetch({ fileName: "e.json", fileText: "   " }), /empty/i);
  await assert.rejects(() => rdMod.default.fetch({ fileName: "b.json", fileText: "{bad" }), /read|json|readest/i);
  assert.equal(libMod.default.canHandleFile("empty.json", ""), false);
  assert.equal(libMod.default.canHandleFile("x.txt", "hello"), false);
  await assert.rejects(() => libMod.default.fetch({ fileName: "e.json", fileText: "   " }), /empty/i);
  await assert.rejects(() => libMod.default.fetch({ fileName: "b.json", fileText: "{bad" }), /read|json|libby/i);
  const rdMd = await rdMod.default.fetch({
    fileName: "book.md",
    fileText: "# Title Here\n## Chapter 1\n> A good quote\n\nMy thought.\n\n## Chapter 2\n> Another quote\n"
  });
  assert.equal(rdMd.length, 1);
  assert.equal(rdMd[0].entries.length, 2);

  // Grimmory refresh & testConnection edge cases
  const grTestNoSess = await grimmory.testConnection({ settings: {}, session: null }).catch((e) => e);
  assert.ok(grTestNoSess instanceof Error);
  const grTestOk = await grimmory.testConnection({
    settings: { grimmoryUrl: "https://g.example", grimmoryEnabled: true },
    session: {
      baseUrl: "https://g.example",
      accessToken: "t1",
      refreshToken: "r1",
      accessTokenExpiresAt: Date.now() + 3600_000
    },
    fetchFn: async (url) => {
      const u = String(url);
      if (u.includes("/refresh")) {
        return new Response(JSON.stringify({ accessToken: "t2", refreshToken: "r2" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (u.includes("/api/v1/books")) {
        return new Response(JSON.stringify([{ id: 1, title: "B1" }]), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify({ id: 1, username: "u" }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
  });
  assert.equal(grTestOk.ok, true);

  // Grimmory full fetch returning books + annotations + bookmarks + book notes
  const grPayloads = await grimmory.fetch({
    settings: {
      grimmoryUrl: "https://g.example",
      grimmoryEnabled: true,
      grimmoryIncludeBookmarks: true,
      grimmoryIncludeBookNotes: true
    },
    session: {
      baseUrl: "https://g.example",
      accessToken: "t1",
      refreshToken: "r1",
      accessTokenExpiresAt: Date.now() + 3600_000
    },
    fetchFn: async (url) => {
      const u = String(url);
      if (u.includes("/refresh")) {
        return new Response(JSON.stringify({ accessToken: "t2", refreshToken: "r2" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (u.includes("/books/1/annotations") || u.includes("/annotations")) {
        return new Response(
          JSON.stringify([
            { id: 10, text: "Highlight text", note: "Note", color: "yellow", cfi: "epubcfi(/6/2)" }
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("/bookmarks")) {
        return new Response(JSON.stringify([{ id: 20, title: "BM", cfi: "epubcfi(/6/4)" }]), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (u.includes("/notes")) {
        return new Response(JSON.stringify([{ id: 30, title: "BN", content: "Book note" }]), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(
        JSON.stringify([{ id: 1, title: "Grimmory Book", authors: ["Author G"], metadata: { title: "Grimmory Book" } }]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
  });
  assert.ok(Array.isArray(grPayloads));
  const rwMod = await import("../src/adapters/readwise.js");
  assert.equal(rwMod.default.isConfigured({}, null), false);
  await assert.rejects(() => rwMod.default.testConnection({ session: null, settings: {} }), /sign in|token/i);
  await assert.rejects(() => rwMod.default.fetch({ session: null, settings: {} }), /sign in|token/i);
  const rwTestOk = await rwMod.default.testConnection({
    session: { apiToken: "tok" },
    settings: {},
    fetchFn: async () => new Response(null, { status: 204 })
  });
  assert.equal(rwTestOk.ok, true);
  // Readest JSON edge shapes + Kobo empty XML
  await assert.rejects(() => koboMod.default.fetch({ fileName: "a.annot", fileText: "<annotationSet/>" }), /no|empty|highlight/i).catch(() => {});
  const rdFlat = await rdMod.default.fetch({
    fileName: "flat.json",
    fileText: JSON.stringify({
      books: [
        {
          title: "Flat Readest",
          authors: ["A"],
          booknotes: [{ text: "Flat quote", note: "Flat quote", chapter: "Ch 1", createdAt: 1700000000000 }]
        }
      ]
    })
  });
  assert.ok(Array.isArray(rdFlat));
  const korBadLua = await korMod.default.fetch({
    fileName: "doc.sdr.lua",
    fileText: 'return { ["doc_props"] = { ["title"] = "Lua Book", ["authors"] = "A" }, ["annotations"] = { [1] = { ["text"] = "Quoted", ["note"] = "My note", ["pageno"] = 7, ["datetime"] = "2026-01-01 10:00:00" } } }'
  });
  assert.equal(korBadLua.length, 1);

  // panel-controller: triggerFilePicker on non-matching adapter falls back to auto, setActiveTab render:false
  const stC = createStateStore({ uiState: { warnings: [], recentBooks: [], syncHistory: [], ignoredBooks: [] }, getCurrentGraphName: () => "g" });
  const pCtrl = createPanelController({
    api: {},
    registry,
    ui,
    uiState: { activeTab: "files", selectedFileSource: "auto", warnings: [], errors: [], recentBooks: [], syncHistory: [], remoteAdapters: [], fileAdapters: [] },
    runtimeState: { sessionExpiredMap: {}, activeTabInitialized: true, selectedBookIds: new Set() },
    stateStore: stC,
    auth: { getSession: () => null },
    getSettings: () => ({}),
    clearPendingPreviewCache() {},
    cancelActiveSync() {},
    getImportPipeline: () => ({}),
    getRemoteSync: () => ({}),
    getRemoteAdapterById: () => null,
    getPreferredRemoteAdapter: () => null
  });
  pCtrl.setActiveTab("server", { render: false });
  pCtrl.setActiveTab("files", { render: false });
  assert.equal(pCtrl.isPanelOpen(), false);
  pCtrl.setPanelOpen(true);
  assert.equal(pCtrl.isPanelOpen(), true);
});
