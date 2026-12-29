/**
 * Logseq Plugin: Reading Sync
 *
 * Modular composition root for extensible, non-destructive reading highlights
 * and notes sync across Logseq DB and Markdown graphs.
 */

import defaultAuthStore from "./src/auth-store.js";
import {
  AUTO_DETECT_ORDER,
  ACTIVE_TAB_STORAGE_KEY,
  TOMBSTONES_KEY_PREFIX,
  MAX_TOMBSTONES,
  SETTINGS_DEBOUNCE_MS,
  STARTER_QUERIES,
  NON_HIGHLIGHT_EXTENSIONS,
  getOrderedFileAdapters,
  safeLogError,
  safeLogWarn,
  formatStats
} from "./src/runtime/constants.js";
import {
  SETTINGS_SCHEMA,
  buildSettingsSchema,
  filterFolderFiles,
  computeAutoSyncNotice,
  formatConfirmActionLabel
} from "./src/runtime/settings-schema.js";
import { createStateStore } from "./src/runtime/state-store.js";
import { createScheduler } from "./src/runtime/scheduler.js";
import { createImportPipeline } from "./src/runtime/import-pipeline.js";
import { createRemoteSyncController } from "./src/runtime/remote-sync.js";
import { createPanelController } from "./src/runtime/panel-controller.js";

function createRuntime(deps = {}) {
  const api = deps.logseq;
  const registry = deps.registry;
  const engine = deps.engine;
  const ui = deps.ui;
  const fetchFn = deps.fetchFn;
  const authStore = Object.prototype.hasOwnProperty.call(deps, "authStore")
    ? deps.authStore
    : defaultAuthStore;

  const auth = {
    getSession(adapterId) {
      if (!authStore || typeof authStore.getSession !== "function" || !adapterId) return null;
      try {
        return authStore.getSession(adapterId) || null;
      } catch (_) {
        return null;
      }
    },
    setSession(adapterId, session, opts) {
      if (!authStore || typeof authStore.setSession !== "function" || !adapterId) return null;
      try {
        return authStore.setSession(adapterId, session, opts);
      } catch (_) {
        return null;
      }
    },
    updateSessionTokens(adapterId, next) {
      if (!authStore || typeof authStore.updateSessionTokens !== "function" || !adapterId) {
        return null;
      }
      try {
        return authStore.updateSessionTokens(adapterId, next);
      } catch (_) {
        return null;
      }
    },
    clearSession(adapterId) {
      if (!authStore || typeof authStore.clearSession !== "function" || !adapterId) return;
      try {
        authStore.clearSession(adapterId);
      } catch (_) {
        // Ignore cleanup errors
      }
    },
    clearAllMemory() {
      if (!authStore || typeof authStore.clearAllMemory !== "function") return;
      try {
        authStore.clearAllMemory();
      } catch (_) {
        // Ignore cleanup errors
      }
    }
  };

  const runtimeState = {
    syncInProgress: false,
    graphEpoch: 0,
    activeAbortController: null,
    selfSettingsUpdateUntil: 0,
    pendingSettingsPatch: null,
    pendingFilePayloads: null,
    pendingPreviewCache: null,
    selectedBookIds: new Set(),
    sessionExpiredMap: {},
    currentGraphName: "",
    activeTabInitialized: false
  };

  const disposers = [];

  const uiState = {
    busy: false,
    activeTab: "files",
    selectedServerId: "",
    statusText: "Ready to sync.",
    statusLevel: "info",
    lastSummary: "",
    lastSyncedAt: "",
    recentBooks: [],
    warnings: [],
    errors: [],
    preview: null,
    previewFilterQuery: "",
    hasCompletedManualSync: false,
    selectedFileSource: "auto",
    ignoredBooks: [],
    hasCursor: false,
    skipDeletedEntries: true,
    tombstoneCount: 0,
    syncHistory: [],
    autoSyncNotice: "",
    showQuickSetup: false,
    quickSetupAdapterId: "",
    quickSetupValues: { url: "", username: "" },
    quickSetupKeepSignedIn: true,
    keepSignedIn: true,
    quickSetupError: "",
    quickSetupTargetName: "",
    quickSetup: null,
    hasSavedPassword: false,
    remoteAdapters: [],
    fileAdapters: []
  };

  function getSettings() {
    const base = (api && api.settings) || {};
    return runtimeState.pendingSettingsPatch
      ? { ...base, ...runtimeState.pendingSettingsPatch }
      : base;
  }

  function clearPendingPreviewCache() {
    runtimeState.pendingPreviewCache = null;
  }

  async function refreshCurrentGraphName() {
    if (api && api.App && typeof api.App.getCurrentGraph === "function") {
      try {
        const g = await api.App.getCurrentGraph();
        runtimeState.currentGraphName = g && g.name ? String(g.name) : "";
      } catch (_) {
        runtimeState.currentGraphName = "";
      }
    }
    return runtimeState.currentGraphName;
  }

  function getRemoteAdapterById(id) {
    const target = String(id || "").trim();
    if (!target || !registry || typeof registry.getRemoteAdapters !== "function") return null;
    return registry.getRemoteAdapters().find((a) => a && a.id === target) || null;
  }

  function getPreferredRemoteAdapter() {
    const remotes =
      registry && typeof registry.getRemoteAdapters === "function"
        ? registry.getRemoteAdapters()
        : [];
    return (
      getRemoteAdapterById(uiState.quickSetupAdapterId) ||
      remotes.find((a) => a && a.id === "grimmory") ||
      remotes.find((a) => a && a.quickSetup) ||
      remotes[0] ||
      null
    );
  }

  let panelController = null;
  let importPipeline = null;
  let remoteSync = null;

  async function notify(message, type, opts = {}) {
    const fromPanel = Boolean(opts && opts.fromPanel);
    const forceToast = Boolean(opts && opts.forceToast);
    if (panelController && panelController.isPanelOpen() && fromPanel && !forceToast) {
      panelController.announceStatus(message);
      return;
    }
    if (api && api.UI && typeof api.UI.showMsg === "function") {
      await api.UI.showMsg(message, type || "info");
    }
  }

  function cancelActiveSync() {
    if (runtimeState.activeAbortController) {
      uiState.statusText = "Cancelling…";
      uiState.statusLevel = "info";
      if (panelController) panelController.renderPanel();
      try {
        runtimeState.activeAbortController.abort();
      } catch (_) {
        // Ignore abort errors
      }
    }
  }

  const stateStore = createStateStore({
    uiState,
    getCurrentGraphName: () => runtimeState.currentGraphName,
    onRender: () => {
      if (panelController) panelController.renderPanel();
    }
  });

  const scheduler = createScheduler({
    api,
    getSettings,
    runAutoSync: () => remoteSync.runRemoteSync({ silent: true })
  });

  panelController = createPanelController({
    api,
    registry,
    ui,
    uiState,
    runtimeState,
    stateStore,
    auth,
    getSettings,
    clearPendingPreviewCache,
    cancelActiveSync,
    getImportPipeline: () => importPipeline,
    getRemoteSync: () => remoteSync,
    getRemoteAdapterById,
    getPreferredRemoteAdapter
  });

  importPipeline = createImportPipeline({
    api,
    registry,
    engine,
    uiState,
    runtimeState,
    stateStore,
    getSettings,
    notify,
    clearPendingPreviewCache,
    getPanelController: () => panelController
  });

  remoteSync = createRemoteSyncController({
    api,
    registry,
    engine,
    fetchFn,
    uiState,
    runtimeState,
    stateStore,
    scheduler,
    auth,
    getSettings,
    notify,
    clearPendingPreviewCache,
    getPanelController: () => panelController,
    getImportPipeline: () => importPipeline,
    getPreferredRemoteAdapter
  });

  async function copyStarterQueries() {
    try {
      const clip =
        typeof navigator !== "undefined" && navigator && navigator.clipboard
          ? navigator.clipboard
          : null;
      if (clip && typeof clip.writeText === "function") {
        await clip.writeText(STARTER_QUERIES);
        await notify(
          "Reading Sync: Copied starter Logseq queries to your clipboard.",
          "success",
          { forceToast: true }
        );
        return { ok: true, copied: true, text: STARTER_QUERIES };
      }
    } catch (err) {
      safeLogWarn("[Reading Sync] Could not copy starter queries:", err);
    }
    await notify(
      "Reading Sync: Clipboard unavailable in this window. Copy the starter queries from README.md.",
      "info",
      { forceToast: true }
    );
    return { ok: false, copied: false, text: STARTER_QUERIES };
  }

  function notifyAdaptersSettingsChanged() {
    const adapters =
      registry && typeof registry.listAdapters === "function" ? registry.listAdapters() : [];
    for (const adapter of adapters) {
      if (adapter && typeof adapter.onSettingsChanged === "function") {
        try {
          adapter.onSettingsChanged();
        } catch (err) {
          safeLogWarn(`[Reading Sync] onSettingsChanged failed for ${adapter.id}:`, err);
        }
      }
    }
  }

  function trackDisposer(maybeUnsub) {
    if (typeof maybeUnsub === "function") {
      disposers.push(maybeUnsub);
    }
  }

  function registerModelAndUI() {
    if (!api) return;
    if (typeof api.provideStyle === "function" && ui) {
      const hostStyles =
        typeof ui.getHostStyles === "function" ? ui.getHostStyles() : ui.getStyles();
      api.provideStyle(hostStyles);
    }

    if (typeof api.setMainUIInlineStyle === "function") {
      api.setMainUIInlineStyle({
        position: "fixed",
        top: "0",
        left: "0",
        width: "100vw",
        height: "100vh",
        zIndex: "9999",
        background: "transparent"
      });
    }

    if (typeof api.provideModel === "function") {
      api.provideModel({
        togglePanel() {
          panelController.togglePanel();
        },
        closePanel() {
          panelController.closePanel();
        },
        syncRemoteNow() {
          remoteSync
            .runRemoteSync({ silent: false, forceToast: true })
            .catch((e) => safeLogError("[Reading Sync]", e));
        },
        previewSync() {
          remoteSync
            .runRemoteSync({ silent: false, dryRun: true, forceToast: true })
            .catch((e) => safeLogError("[Reading Sync]", e));
        },
        testConnection() {
          remoteSync
            .testRemoteConnection({ forceToast: true })
            .catch((e) => safeLogError("[Reading Sync]", e));
        },
        openFilePicker(adapterId) {
          const safeId =
            typeof adapterId === "string" && adapterId.trim() ? adapterId.trim() : "auto";
          panelController.triggerFilePicker(safeId);
        },
        openSettings() {
          panelController.closePanel();
          if (typeof api.showSettingsUI === "function") {
            api.showSettingsUI();
          }
        }
      });
    }

    if (api.App && typeof api.App.registerUIItem === "function") {
      api.App.registerUIItem("toolbar", {
        key: "logseq-reading-sync-toolbar",
        template: `
          <a class="lrs-toolbar-btn" data-on-click="togglePanel" title="Reading Sync" role="button" tabindex="0" aria-label="Open Reading Sync">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path>
              <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path>
              <path d="M9.5 10.5a3 3 0 0 1 5.2-1"></path>
              <path d="M14.5 13.5a3 3 0 0 1-5.2 1"></path>
            </svg>
          </a>
        `
      });
    }

    if (api.App && typeof api.App.registerCommandPalette === "function") {
      trackDisposer(
        api.App.registerCommandPalette(
          { key: "reading-sync-run", label: "Reading Sync: Sync Highlights Now" },
          () => {
            remoteSync
              .runRemoteSync({ silent: false, forceToast: true })
              .catch((e) => safeLogError("[Reading Sync]", e));
          }
        )
      );
      trackDisposer(
        api.App.registerCommandPalette(
          { key: "reading-sync-preview", label: "Reading Sync: Preview Changes" },
          () => {
            panelController.openPanel();
            remoteSync
              .runRemoteSync({ silent: false, dryRun: true, forceToast: true })
              .catch((e) => safeLogError("[Reading Sync]", e));
          }
        )
      );
      trackDisposer(
        api.App.registerCommandPalette(
          { key: "reading-sync-current-book", label: "Reading Sync: Sync Current Book" },
          () => {
            remoteSync
              .syncCurrentBook({ forceToast: true })
              .catch((e) => safeLogError("[Reading Sync]", e));
          }
        )
      );
      trackDisposer(
        api.App.registerCommandPalette(
          { key: "reading-sync-starter-queries", label: "Reading Sync: Copy Starter Queries" },
          () => {
            copyStarterQueries().catch((e) => safeLogError("[Reading Sync]", e));
          }
        )
      );
      trackDisposer(
        api.App.registerCommandPalette(
          { key: "reading-sync-panel", label: "Reading Sync: Open Sync Panel" },
          () => {
            panelController.openPanel();
          }
        )
      );

      const fileAdapters = getOrderedFileAdapters(registry);
      for (const adapter of fileAdapters) {
        trackDisposer(
          api.App.registerCommandPalette(
            {
              key: `reading-sync-import-${adapter.id}`,
              label: `Reading Sync: Import ${adapter.name}`
            },
            () => {
              panelController.openPanel();
              panelController.triggerFilePicker(adapter.id);
            }
          )
        );
      }
    }

    if (api.App && typeof api.App.onThemeModeChanged === "function") {
      trackDisposer(
        api.App.onThemeModeChanged((ev) => {
          if (ev && ev.mode) panelController.applyTheme(ev.mode);
        })
      );
    }

    if (typeof api.on === "function") {
      const onVis = (ev) => {
        panelController.setPanelOpen(Boolean(ev && ev.visible));
      };
      api.on("ui:visible:changed", onVis);
      disposers.push(() => {
        if (typeof api.off === "function") {
          api.off("ui:visible:changed", onVis);
        }
      });
    }

    if (api.App && typeof api.App.onCurrentGraphChanged === "function") {
      trackDisposer(
        api.App.onCurrentGraphChanged(() => {
          runtimeState.graphEpoch++;
          if (runtimeState.activeAbortController) {
            try {
              runtimeState.activeAbortController.abort();
            } catch (_) {
              // Ignore abort errors
            }
          }
          runtimeState.pendingSettingsPatch = null;
          runtimeState.pendingFilePayloads = null;
          clearPendingPreviewCache();
          runtimeState.selectedBookIds = new Set();
          scheduler.resetBackoff();
          stateStore.resetForGraphSwitch();
          refreshCurrentGraphName()
            .then((name) => {
              stateStore.loadPersistedState(name);
              panelController.renderPanel();
            })
            .catch(() => panelController.renderPanel());
        })
      );
    }

    panelController.renderPanel();
    panelController.syncThemeFromHost();
  }

  function start() {
    let lastShowAdvanced = Boolean(getSettings().showAdvancedSettings);
    if (api && typeof api.useSettingsSchema === "function") {
      api.useSettingsSchema(buildSettingsSchema(registry, { showAdvanced: lastShowAdvanced }));
    }

    refreshCurrentGraphName()
      .then((name) => {
        stateStore.loadPersistedState(name);
        panelController.renderPanel();
      })
      .catch(() => {
        stateStore.loadPersistedState("");
      });

    registerModelAndUI();
    scheduler.configureSchedule();
    if (remoteSync.needsLegacyGrimmoryMigration()) {
      remoteSync
        .maybeMigrateLegacyGrimmoryPassword()
        .then((res) => {
          if (res && res.migrated) panelController.renderPanel();
        })
        .catch(() => {});
    }

    if (api && typeof api.onSettingsChanged === "function") {
      trackDisposer(
        api.onSettingsChanged((nextSettings) => {
          runtimeState.pendingSettingsPatch = null;
          clearPendingPreviewCache();
          const current =
            nextSettings && typeof nextSettings === "object" ? nextSettings : getSettings();
          const nextShowAdvanced = Boolean(current && current.showAdvancedSettings);
          if (nextShowAdvanced !== lastShowAdvanced) {
            lastShowAdvanced = nextShowAdvanced;
            if (typeof api.useSettingsSchema === "function") {
              api.useSettingsSchema(
                buildSettingsSchema(registry, { showAdvanced: nextShowAdvanced })
              );
            }
          }
          const isSelfUpdate = Date.now() < runtimeState.selfSettingsUpdateUntil;
          if (isSelfUpdate) {
            runtimeState.selfSettingsUpdateUntil = 0;
          }
          const shouldNotifyAdapters = !isSelfUpdate;
          scheduler.scheduleDebouncedSettingsSync(() => {
            if (shouldNotifyAdapters) {
              notifyAdaptersSettingsChanged();
            }
            scheduler.configureSchedule();
            panelController.renderPanel();
          }, SETTINGS_DEBOUNCE_MS);
        })
      );
    }

    scheduler.scheduleStartupSyncIfEnabled();

    if (api && typeof api.beforeunload === "function") {
      api.beforeunload(async () => {
        runtimeState.pendingSettingsPatch = null;
        runtimeState.pendingFilePayloads = null;
        clearPendingPreviewCache();
        scheduler.clearTimers();
        if (runtimeState.activeAbortController) {
          try {
            runtimeState.activeAbortController.abort();
          } catch (_) {
            // Ignore abort errors
          }
          runtimeState.activeAbortController = null;
        }
        while (disposers.length > 0) {
          const dispose = disposers.pop();
          try {
            dispose();
          } catch (_) {
            // Ignore cleanup errors
          }
        }
        panelController.unbindKeyDown();
        notifyAdaptersSettingsChanged();
        auth.clearAllMemory();
        panelController.closePanel();
      });
    }
  }

  return {
    start,
    openPanel: panelController.openPanel,
    closePanel: panelController.closePanel,
    togglePanel: panelController.togglePanel,
    setActiveTab: panelController.setActiveTab,
    cancelActiveSync,
    testRemoteConnection: remoteSync.testRemoteConnection,
    runRemoteSync: remoteSync.runRemoteSync,
    syncCurrentBook: remoteSync.syncCurrentBook,
    confirmPendingPreview: remoteSync.confirmPendingPreview,
    autoDetectAndImportFiles: importPipeline.autoDetectAndImportFiles,
    importFilesWithAdapter: importPipeline.importFilesWithAdapter,
    importFileWithAdapter: importPipeline.importFileWithAdapter,
    handleFolderOrDropImport: importPipeline.handleFolderOrDropImport,
    ignoreBook: stateStore.ignoreBook,
    clearIgnoredBooks: stateStore.clearIgnoredBooks,
    resetTombstones: stateStore.resetTombstones,
    copyStarterQueries,
    getSettings,
    saveQuickSetup: remoteSync.saveQuickSetup,
    signOutAdapter: remoteSync.signOutAdapter,
    toggleServerEnabled: remoteSync.toggleServerEnabled,
    toggleAdapterAutoSync: remoteSync.toggleAdapterAutoSync,
    maybeMigrateLegacyGrimmoryPassword: remoteSync.maybeMigrateLegacyGrimmoryPassword,
    navigateToBookPage: panelController.navigateToBookPage,
    checkTargetGraphGuard: scheduler.checkTargetGraphGuard,
    configureSchedule: scheduler.configureSchedule,
    clearTimers: scheduler.clearTimers,
    formatStats
  };
}

export {
  AUTO_DETECT_ORDER,
  ACTIVE_TAB_STORAGE_KEY,
  TOMBSTONES_KEY_PREFIX,
  MAX_TOMBSTONES,
  STARTER_QUERIES,
  NON_HIGHLIGHT_EXTENSIONS,
  SETTINGS_SCHEMA,
  buildSettingsSchema,
  filterFolderFiles,
  computeAutoSyncNotice,
  formatConfirmActionLabel,
  createRuntime
};

export default {
  AUTO_DETECT_ORDER,
  ACTIVE_TAB_STORAGE_KEY,
  TOMBSTONES_KEY_PREFIX,
  MAX_TOMBSTONES,
  STARTER_QUERIES,
  NON_HIGHLIGHT_EXTENSIONS,
  SETTINGS_SCHEMA,
  buildSettingsSchema,
  filterFolderFiles,
  computeAutoSyncNotice,
  formatConfirmActionLabel,
  createRuntime
};
