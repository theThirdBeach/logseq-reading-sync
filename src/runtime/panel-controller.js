import {
  SESSION_ONLY_TRUST_NOTE,
  DEFAULT_PERSIST_TRUST_NOTE,
  SECRET_FIELD_KEY_RE,
  normalizeBookId,
  getOrderedFileAdapters,
  safeLogError
} from "./constants.js";
import {
  extractConnectionLabel,
  formatConfirmActionLabel,
  computeAutoSyncNotice,
  getUnifiedAcceptString,
  getImportGuideForSource
} from "./settings-schema.js";

function createPanelController({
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
  getImportPipeline,
  getRemoteSync,
  getRemoteAdapterById,
  getPreferredRemoteAdapter
}) {
  let panelOpen = false;
  let keydownBound = false;

  function isPanelOpen() {
    return panelOpen;
  }

  function setPanelOpen(val) {
    panelOpen = Boolean(val);
  }

  function isAdapterConfigured(adapter, settings) {
    if (!adapter || typeof adapter.isConfigured !== "function") return false;
    const session = auth.getSession(adapter.id);
    try {
      return Boolean(adapter.isConfigured(settings, session));
    } catch (_) {
      return false;
    }
  }

  function formatAuthStatusLabel(adapter, configured, session, sessionExpired, settings) {
    if (sessionExpired) return "Session expired — sign in again";
    if (!configured) return "Not connected";
    if (session) {
      if (adapter && adapter.authType === "api-token") return "API key saved";
      return "Signed in";
    }
    if (adapter && adapter.id === "grimmory" && settings && settings.grimmoryPassword) {
      return "Old saved login — will update automatically";
    }
    return "Connected";
  }

  function refreshAdapterDescriptors() {
    const settings = getSettings();
    const remotes =
      registry && typeof registry.getRemoteAdapters === "function"
        ? registry.getRemoteAdapters()
        : [];
    const files = getOrderedFileAdapters(registry);

    uiState.remoteAdapters = remotes.map((a) => {
      const session = auth.getSession(a.id);
      const configured = isAdapterConfigured(a, settings);
      const expired = Boolean(runtimeState.sessionExpiredMap[a.id]);
      const explicitlyDisabled = Boolean(settings && settings[`${a.id}Enabled`] === false);
      const paused = Boolean(!configured && explicitlyDisabled && session);
      return {
        id: a.id,
        name: a.name,
        shortDescription: a.shortDescription || "",
        configured,
        paused,
        emptyHint: a.emptyHint || "",
        quickSetup: a.quickSetup || null,
        authType: a.authType || "",
        stability: a.stability || "",
        apiVersionTested: a.apiVersionTested || "",
        lastVerified: a.lastVerified || "",
        connectionLabel: extractConnectionLabel(a, settings, session),
        authStatusLabel: paused
          ? "Paused"
          : formatAuthStatusLabel(a, configured, session, expired, settings),
        sessionExpired: expired,
        hasCursor: Boolean(stateStore.getCursor(a.id))
      };
    });

    uiState.fileAdapters = files.map((a) => ({
      id: a.id,
      name: a.name,
      shortDescription: a.shortDescription || "",
      fileAccept: a.fileAccept || ".json,.csv",
      multipleFiles: Boolean(a.multipleFiles),
      exportGuide: a.exportGuide || "",
      stability: a.stability || "",
      apiVersionTested: a.apiVersionTested || "",
      lastVerified: a.lastVerified || ""
    }));

    if (!runtimeState.activeTabInitialized) {
      const savedTab = stateStore.loadPersistedActiveTab();
      if (savedTab === "files" || savedTab === "server") {
        uiState.activeTab = savedTab;
      } else {
        uiState.activeTab = uiState.remoteAdapters.some((r) => r.configured) ? "server" : "files";
      }
      runtimeState.activeTabInitialized = true;
    }

    if (
      !uiState.selectedServerId ||
      !remotes.some((a) => a && a.id === uiState.selectedServerId)
    ) {
      const firstUnconfigured = uiState.remoteAdapters.find((r) => !r.configured && !r.paused);
      uiState.selectedServerId =
        (firstUnconfigured && firstUnconfigured.id) ||
        (remotes[0] && remotes[0].id) ||
        "";
    }

    const activeSetupAdapter =
      getRemoteAdapterById(uiState.quickSetupAdapterId) || getPreferredRemoteAdapter();
    uiState.quickSetupTargetName =
      (activeSetupAdapter && activeSetupAdapter.name) || "Remote Source";
    uiState.quickSetup = (activeSetupAdapter && activeSetupAdapter.quickSetup) || null;
    uiState.hasCompletedManualSync = stateStore.getHasCompletedManualSync();
    const hasLegacyGrimmoryPassword = Boolean(
      activeSetupAdapter && activeSetupAdapter.id === "grimmory" && settings.grimmoryPassword
    );
    uiState.hasSavedPassword = Boolean(
      hasLegacyGrimmoryPassword || auth.getSession(activeSetupAdapter && activeSetupAdapter.id)
    );
    uiState.keepSignedIn = uiState.quickSetupKeepSignedIn !== false;
    uiState.autoSyncNotice = computeAutoSyncNotice(settings);
    uiState.ignoredBooks = stateStore.ignoredBooks.slice();
    uiState.hasCursor = stateStore.hasAnyCursor();
    uiState.skipDeletedEntries = settings.skipDeletedEntries === true;
    uiState.tombstoneCount = stateStore.tombstoneSet.size;
    uiState.syncHistory = stateStore.syncHistory.slice();
  }

  function ensureLiveRegion() {
    if (typeof document === "undefined") return null;
    let live = document.getElementById("lrs-live-region");
    if (live) return live;
    if (typeof document.createElement !== "function") return null;
    const parent =
      document.body && typeof document.body.appendChild === "function" ? document.body : null;
    if (!parent) return null;
    live = document.createElement("div");
    live.id = "lrs-live-region";
    live.className = "lrs-sr-only";
    if (typeof live.setAttribute === "function") {
      live.setAttribute("aria-live", "polite");
      live.setAttribute("aria-atomic", "true");
    }
    parent.appendChild(live);
    return live;
  }

  function announceStatus(text) {
    const live = ensureLiveRegion();
    if (live) {
      live.textContent = String(text || "");
    }
  }

  function updateStatusInPlace(text, level) {
    const msg = String(text || "");
    uiState.statusText = msg;
    if (level) uiState.statusLevel = level;
    if (typeof document !== "undefined") {
      const statusTextEl = document.getElementById("lrs-status-text");
      if (statusTextEl) {
        statusTextEl.textContent = msg;
      }
      const statusEl = document.getElementById("lrs-status");
      if (statusEl) {
        if (level && typeof statusEl.setAttribute === "function") {
          statusEl.setAttribute("data-level", level);
        }
        if (!statusTextEl) {
          statusEl.textContent = msg;
        }
      }
    }
    announceStatus(msg);
  }

  function createProgressHandler(prefix) {
    const verb = prefix || "Syncing";
    return (info) => {
      if (!info || typeof info !== "object") return;
      const rawPhase = info.phase ? String(info.phase) : "";
      if (rawPhase === "schema") {
        updateStatusInPlace("Checking your graph…", "info");
        return;
      }
      if (rawPhase === "done") {
        updateStatusInPlace("Finishing up…", "info");
        return;
      }
      const completed = Number(info.completed);
      const total = Number(info.total);
      const currentBook = info.currentBook ? String(info.currentBook).trim() : "";
      let msg = rawPhase === "book" ? verb : rawPhase || verb;
      if (Number.isFinite(completed) && Number.isFinite(total) && total > 0) {
        const displayIndex =
          rawPhase === "book" ? Math.min(total, Math.max(1, completed + 1)) : completed;
        msg = `${msg} (${displayIndex}/${total})`;
      }
      if (currentBook) {
        msg = `${msg}: ${currentBook}…`;
      }
      updateStatusInPlace(msg, "info");
    };
  }

  function focusElementById(id) {
    if (typeof document === "undefined" || !id) return false;
    const el = document.getElementById(id);
    if (el && typeof el.focus === "function") {
      el.focus();
      return true;
    }
    return false;
  }

  function getFocusableElements(container) {
    if (!container || typeof container.querySelectorAll !== "function") return [];
    const selector = [
      "button:not([disabled])",
      "[href]",
      'input:not([disabled]):not([type="hidden"])',
      "select:not([disabled])",
      "textarea:not([disabled])",
      '[tabindex]:not([tabindex="-1"])'
    ].join(", ");
    const nodes = Array.from(container.querySelectorAll(selector));
    return nodes.filter((el) => {
      if (!el) return false;
      if (el.hidden) return false;
      if (typeof el.getAttribute === "function" && el.getAttribute("aria-hidden") === "true") {
        return false;
      }
      if (el.style && (el.style.display === "none" || el.style.visibility === "hidden")) {
        return false;
      }
      return true;
    });
  }

  function focusPrimaryPanelControl() {
    if (uiState.showQuickSetup) {
      const adapter =
        getRemoteAdapterById(uiState.quickSetupAdapterId) || getPreferredRemoteAdapter();
      const firstField =
        adapter && adapter.quickSetup && Array.isArray(adapter.quickSetup.fields)
          ? adapter.quickSetup.fields[0]
          : null;
      if (firstField && firstField.id && focusElementById(`lrs-setup-field-${firstField.id}`)) {
        return;
      }
      if (focusElementById("lrs-setup-url")) return;
    }
    if (focusElementById(`lrs-tab-${uiState.activeTab || "files"}`)) return;
    if (focusElementById("lrs-close-btn")) return;
    if (typeof document === "undefined") return;
    const panel = document.getElementById("lrs-panel");
    const focusables = getFocusableElements(panel);
    if (focusables.length > 0 && typeof focusables[0].focus === "function") {
      focusables[0].focus();
    }
  }

  function recomputePreviewTotals(preview) {
    if (!preview) return;
    const books = Array.isArray(preview.syncedBooks) ? preview.syncedBooks : [];
    let added = 0;
    let updated = 0;
    let unchanged = 0;
    let skippedLocalEdit = 0;
    let skippedDeleted = 0;
    let selectedAdded = 0;
    let selectedUpdated = 0;
    let selectedCount = 0;
    let selectedChangedBookCount = 0;
    for (const b of books) {
      const bAdd = Number(b && b.added) || 0;
      const bUpd = Number(b && b.updated) || 0;
      added += bAdd;
      updated += bUpd;
      unchanged += Number(b && b.unchanged) || 0;
      skippedLocalEdit += Number(b && b.skippedLocalEdit) || 0;
      skippedDeleted += Number(b && b.skippedDeleted) || 0;
      if (b && b.selected !== false) {
        selectedAdded += bAdd;
        selectedUpdated += bUpd;
        selectedCount++;
        if (bAdd + bUpd > 0) selectedChangedBookCount++;
      }
    }
    preview.booksProcessed = books.length;
    preview.added = added;
    preview.updated = updated;
    preview.unchanged = unchanged;
    preview.skippedLocalEdit = skippedLocalEdit;
    preview.skippedDeleted = skippedDeleted;
    preview.totalAdded = selectedAdded;
    preview.totalUpdated = selectedUpdated;
    preview.selectedCount = selectedCount;
    preview.selectedChangedBookCount = selectedChangedBookCount;
  }

  function formatPreviewTotalsText(preview) {
    const books = Array.isArray(preview && preview.syncedBooks) ? preview.syncedBooks : [];
    const count = books.length;
    const hasSelectable = books.some((b) => Boolean(b && b.externalBookId));
    const selectedCount = Number(preview && preview.selectedCount) || 0;
    const bookLabel =
      hasSelectable && selectedCount < count
        ? `${selectedCount} of ${count} books selected`
        : `${count} ${count === 1 ? "book" : "books"}`;
    let totalUnchanged = 0;
    let totalSkipped = 0;
    let totalSkippedDeleted = 0;
    for (const b of books) {
      if (!b || b.selected === false) continue;
      totalUnchanged += Number(b.unchanged) || 0;
      totalSkipped += Number(b.skippedLocalEdit) || 0;
      totalSkippedDeleted += Number(b.skippedDeleted) || 0;
    }
    const parts = [bookLabel, `${Number(preview && preview.totalAdded) || 0} new`];
    const totalUpdated = Number(preview && preview.totalUpdated) || 0;
    if (totalUpdated > 0) parts.push(`${totalUpdated} updated`);
    parts.push(`${totalUnchanged} already synced`);
    if (totalSkipped > 0) parts.push(`${totalSkipped} local kept`);
    if (totalSkippedDeleted > 0) parts.push(`${totalSkippedDeleted} deleted notes skipped`);
    return parts.join(" · ");
  }

  function updateConfirmButtonInPlace() {
    if (typeof document === "undefined" || !uiState.preview) return;
    recomputePreviewTotals(uiState.preview);
    const totalsEl =
      typeof document.querySelector === "function"
        ? document.querySelector(".lrs-preview-totals")
        : null;
    if (totalsEl) {
      totalsEl.textContent =
        typeof ui.formatPreviewImpactSummary === "function"
          ? ui.formatPreviewImpactSummary(uiState.preview)
          : formatPreviewTotalsText(uiState.preview);
    }
    const selectAllEl = document.getElementById("lrs-preview-select-all");
    if (selectAllEl) {
      const allBooks = Array.isArray(uiState.preview.syncedBooks)
        ? uiState.preview.syncedBooks
        : [];
      const selectableBooks = allBooks.filter((b) => Boolean(b && b.externalBookId));
      const selCount = selectableBooks.filter((b) => b.selected !== false).length;
      const totalSelectable = selectableBooks.length;
      selectAllEl.checked = totalSelectable > 0 && selCount === totalSelectable;
      selectAllEl.indeterminate = selCount > 0 && selCount < totalSelectable;
      const labelText = `Select all (${selCount} of ${totalSelectable})`;
      if (
        selectAllEl.parentElement &&
        typeof selectAllEl.parentElement.querySelector === "function"
      ) {
        const spanEl = selectAllEl.parentElement.querySelector("span");
        if (spanEl) spanEl.textContent = labelText;
      } else if (typeof document.querySelector === "function") {
        const spanEl = document.querySelector(".lrs-preview-select-all-row span");
        if (spanEl) spanEl.textContent = labelText;
      }
    }
    const confirmBtn = document.getElementById("lrs-confirm-sync-btn");
    if (!confirmBtn) return;
    const selectedCount = Number(uiState.preview.selectedCount) || 0;
    const noteCount =
      (Number(uiState.preview.totalAdded) || 0) + (Number(uiState.preview.totalUpdated) || 0);
    const changedBooks = Number(uiState.preview.selectedChangedBookCount) || 0;
    const hasSelectedChanges = noteCount > 0;
    confirmBtn.disabled = Boolean(uiState.busy || selectedCount === 0 || !hasSelectedChanges);
    if (selectedCount === 0) {
      confirmBtn.textContent = "No books selected";
    } else if (!hasSelectedChanges) {
      confirmBtn.textContent = "No changes selected";
    } else {
      confirmBtn.textContent = formatConfirmActionLabel(
        uiState.preview.sourceType,
        noteCount,
        changedBooks || selectedCount
      );
    }
  }

  function buildPreviewState(stats, extras = {}) {
    uiState.previewFilterQuery = "";
    const rawBooks = Array.isArray(stats && stats.syncedBooks) ? stats.syncedBooks : [];
    runtimeState.selectedBookIds = new Set();
    let changedBookCount = 0;
    const syncedBooks = rawBooks.map((book) => {
      const extId = normalizeBookId(book && book.externalBookId);
      if (extId) runtimeState.selectedBookIds.add(extId);
      if ((Number(book && book.added) || 0) + (Number(book && book.updated) || 0) > 0) {
        changedBookCount++;
      }
      return {
        ...book,
        selected: true
      };
    });
    const added = Number(stats && stats.added) || 0;
    const updated = Number(stats && stats.updated) || 0;
    const noteCount = added + updated;
    const sourceType = extras.sourceType || "remote";
    const defaultConfirmLabel = formatConfirmActionLabel(
      sourceType,
      noteCount,
      changedBookCount || syncedBooks.length
    );
    return {
      ...(stats || {}),
      syncedBooks,
      totalAdded: added,
      totalUpdated: updated,
      selectedCount: syncedBooks.length,
      selectedChangedBookCount: changedBookCount,
      graphName: runtimeState.currentGraphName || "",
      sampleNotes: Array.isArray(stats && stats.sampleNotes) ? stats.sampleNotes : [],
      confirmLabel: extras.confirmLabel || defaultConfirmLabel,
      ...extras
    };
  }

  function captureQuickSetupInputs() {
    if (typeof document === "undefined" || !uiState.showQuickSetup) return { secrets: {} };
    const adapter =
      getRemoteAdapterById(uiState.quickSetupAdapterId) || getPreferredRemoteAdapter();
    const fields =
      adapter && adapter.quickSetup && Array.isArray(adapter.quickSetup.fields)
        ? adapter.quickSetup.fields
        : null;
    const secrets = {};
    if (fields) {
      for (const field of fields) {
        if (!field || !field.id) continue;
        const el =
          document.getElementById(`lrs-setup-field-${field.id}`) ||
          (typeof document.querySelector === "function"
            ? document.querySelector(`[data-setup-field="${field.id}"]`)
            : null);
        if (!el) continue;
        if (field.secret || field.type === "password" || SECRET_FIELD_KEY_RE.test(field.id)) {
          secrets[field.id] = el.value || "";
        } else {
          uiState.quickSetupValues[field.id] = el.value || "";
        }
      }
    }
    const urlInput = document.getElementById("lrs-setup-url");
    const userInput = document.getElementById("lrs-setup-username");
    const passInput = document.getElementById("lrs-setup-password");
    if (urlInput) uiState.quickSetupValues.url = urlInput.value;
    if (userInput) uiState.quickSetupValues.username = userInput.value;
    if (passInput && !secrets.password) secrets.password = passInput.value || "";
    const keepEl = document.getElementById("lrs-setup-keep-signed-in");
    if (keepEl && typeof keepEl.checked === "boolean") {
      uiState.quickSetupKeepSignedIn = keepEl.checked;
      uiState.keepSignedIn = keepEl.checked;
    }
    return { secrets, password: secrets.password || "" };
  }

  function readQuickSetupFormValues(adapter) {
    const values = {};
    const fields =
      adapter && adapter.quickSetup && Array.isArray(adapter.quickSetup.fields)
        ? adapter.quickSetup.fields
        : [];
    if (typeof document !== "undefined") {
      for (const field of fields) {
        if (!field || !field.id) continue;
        const el =
          document.getElementById(`lrs-setup-field-${field.id}`) ||
          (typeof document.querySelector === "function"
            ? document.querySelector(`[data-setup-field="${field.id}"]`)
            : null);
        if (el) {
          values[field.id] = el.value != null ? String(el.value) : "";
        }
      }
      const urlInput = document.getElementById("lrs-setup-url");
      const userInput = document.getElementById("lrs-setup-username");
      const passInput = document.getElementById("lrs-setup-password");
      if (urlInput && values.url === undefined) values.url = urlInput.value || "";
      if (userInput && values.username === undefined) values.username = userInput.value || "";
      if (passInput && values.password === undefined) values.password = passInput.value || "";
    }
    const keepEl =
      typeof document !== "undefined" ? document.getElementById("lrs-setup-keep-signed-in") : null;
    const defaultKeep =
      adapter && adapter.quickSetup && typeof adapter.quickSetup.defaultKeepSignedIn === "boolean"
        ? adapter.quickSetup.defaultKeepSignedIn
        : true;
    const keepSignedIn =
      keepEl && typeof keepEl.checked === "boolean" ? keepEl.checked : defaultKeep;
    return { values, keepSignedIn };
  }

  function openSetupForAdapter(adapterId) {
    const settings = getSettings();
    const adapter =
      getRemoteAdapterById(adapterId) ||
      getRemoteAdapterById(uiState.selectedServerId) ||
      getPreferredRemoteAdapter();
    if (!adapter) return;
    const isSameOpen = uiState.showQuickSetup && uiState.quickSetupAdapterId === adapter.id;
    uiState.showQuickSetup = !isSameOpen;
    uiState.quickSetupAdapterId = adapter.id;
    uiState.selectedServerId = adapter.id;
    uiState.quickSetupError = "";
    const urlProp = `${adapter.id}Url`;
    const userProp = `${adapter.id}Username`;
    uiState.quickSetupValues = {
      url: (settings && settings[urlProp]) || "",
      username: (settings && settings[userProp]) || ""
    };
    uiState.quickSetupKeepSignedIn =
      adapter.quickSetup && typeof adapter.quickSetup.defaultKeepSignedIn === "boolean"
        ? adapter.quickSetup.defaultKeepSignedIn
        : true;
    uiState.keepSignedIn = uiState.quickSetupKeepSignedIn;
    uiState.hasSavedPassword = Boolean(
      auth.getSession(adapter.id) || (adapter.id === "grimmory" && settings.grimmoryPassword)
    );
    renderPanel();
    if (uiState.showQuickSetup) {
      focusPrimaryPanelControl();
    } else {
      focusElementById("lrs-open-setup-btn");
    }
  }

  function setActiveTab(tab, opts = {}) {
    const next = tab === "server" ? "server" : "files";
    uiState.activeTab = next;
    runtimeState.activeTabInitialized = true;
    stateStore.persistActiveTab(next);
    if (opts.render !== false) {
      renderPanel();
    }
  }

  function triggerUnifiedFilePicker() {
    if (typeof document === "undefined") return;
    const input = document.getElementById("lrs-file-input-unified");
    if (!input) return;
    input.value = "";
    input.onchange = async () => {
      const files = Array.from(input.files || []);
      if (files.length === 0) return;
      const selected = String(uiState.selectedFileSource || "auto").trim() || "auto";
      const pipeline = getImportPipeline();
      try {
        if (selected !== "auto") {
          await pipeline.importFilesWithAdapter(selected, files, { dryRun: true, fromPanel: true });
        } else {
          await pipeline.autoDetectAndImportFiles(files, { dryRun: true, fromPanel: true });
        }
      } catch (err) {
        safeLogError("[Reading Sync] File import failed:", err);
      }
    };
    input.click();
  }

  function triggerFilePicker(adapterId) {
    if (typeof document === "undefined") return;
    const input = document.getElementById("lrs-file-input-unified");
    if (!input) return;
    const requested = String(adapterId || "").trim();
    const filesList = getOrderedFileAdapters(registry);
    const matchedAdapter =
      requested && requested !== "auto"
        ? filesList.find((a) => a && a.id === requested)
        : null;
    const effectiveSource = matchedAdapter ? matchedAdapter.id : "auto";
    uiState.selectedFileSource = effectiveSource;
    const sourceSelect = document.getElementById("lrs-file-source-select");
    if (sourceSelect) {
      sourceSelect.value = effectiveSource;
    }
    const guideEl = document.getElementById("lrs-import-guide");
    if (guideEl) {
      guideEl.textContent = getImportGuideForSource(registry, effectiveSource);
    }
    const nextAccept = getUnifiedAcceptString(registry, effectiveSource);
    if (typeof input.setAttribute === "function") {
      input.setAttribute("accept", nextAccept);
    } else {
      input.accept = nextAccept;
    }
    input.value = "";
    input.onchange = async () => {
      const files = Array.from(input.files || []);
      if (files.length === 0) return;
      const selected =
        effectiveSource || String(uiState.selectedFileSource || "auto").trim() || "auto";
      const pipeline = getImportPipeline();
      try {
        if (selected !== "auto") {
          await pipeline.importFilesWithAdapter(selected, files, { dryRun: true, fromPanel: true });
        } else {
          await pipeline.autoDetectAndImportFiles(files, { dryRun: true, fromPanel: true });
        }
      } catch (err) {
        safeLogError(`[Reading Sync] ${selected} import failed:`, err);
      }
    };
    input.click();
  }

  function applyTheme(mode) {
    if (typeof document === "undefined" || !document.documentElement) return;
    document.documentElement.setAttribute("data-theme", mode === "light" ? "light" : "dark");
  }

  async function syncThemeFromHost() {
    if (!api || !api.App || typeof api.App.getUserConfigs !== "function") return;
    try {
      const cfg = await api.App.getUserConfigs();
      if (cfg && cfg.preferredThemeMode) {
        applyTheme(cfg.preferredThemeMode);
      }
    } catch (_) {
      // Keep default dark theme
    }
  }

  async function navigateToBookPage(pageName) {
    closePanel();
    if (api && api.App && typeof api.App.pushState === "function") {
      try {
        await api.App.pushState("page", { name: pageName });
      } catch (err) {
        safeLogError("[Reading Sync] Could not navigate to page:", err);
      }
    }
  }

  function bindPanelEvents() {
    if (typeof document === "undefined") return;
    const remoteSync = getRemoteSync();
    const pipeline = getImportPipeline();

    const backdrop = document.getElementById("lrs-backdrop");
    const closeBtn = document.getElementById("lrs-close-btn");
    const settingsBtn = document.getElementById("lrs-settings-btn");
    const cancelBtn = document.getElementById("lrs-cancel-btn");
    const openSetupBtn = document.getElementById("lrs-open-setup-btn");
    const setupSaveBtn = document.getElementById("lrs-setup-save-btn");
    const setupCancelBtn = document.getElementById("lrs-setup-cancel-btn");
    const previewBtn = document.getElementById("lrs-preview-btn");
    const previewDismissBtn = document.getElementById("lrs-preview-dismiss-btn");
    const confirmSyncBtn = document.getElementById("lrs-confirm-sync-btn");
    const testBtn = document.getElementById("lrs-test-btn");

    if (backdrop) backdrop.addEventListener("click", () => closePanel());
    if (closeBtn) closeBtn.addEventListener("click", () => closePanel());
    if (cancelBtn) cancelBtn.addEventListener("click", () => cancelActiveSync());

    const tabFilesBtn = document.getElementById("lrs-tab-files");
    const tabServerBtn = document.getElementById("lrs-tab-server");
    const onTabKeyDown = (e) => {
      if (!e) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        if (typeof e.preventDefault === "function") e.preventDefault();
        const nextTab = uiState.activeTab === "files" ? "server" : "files";
        setActiveTab(nextTab);
        focusElementById(`lrs-tab-${nextTab}`);
      }
    };
    if (tabFilesBtn) {
      tabFilesBtn.addEventListener("click", () => setActiveTab("files"));
      tabFilesBtn.addEventListener("keydown", onTabKeyDown);
    }
    if (tabServerBtn) {
      tabServerBtn.addEventListener("click", () => setActiveTab("server"));
      tabServerBtn.addEventListener("keydown", onTabKeyDown);
    }

    const serverPicker = document.getElementById("lrs-server-picker");
    if (serverPicker) {
      serverPicker.addEventListener("change", () => {
        const nextId = String(serverPicker.value || "").trim();
        uiState.selectedServerId = nextId;
        const selected = uiState.remoteAdapters.find((a) => a && a.id === nextId);
        const descEl = document.getElementById("lrs-server-picker-desc");
        if (descEl && selected) {
          descEl.textContent = selected.shortDescription || "";
        }
        const setupBtn = document.getElementById("lrs-open-setup-btn");
        if (setupBtn && selected) {
          setupBtn.textContent = `Connect ${selected.name}`;
          if (typeof setupBtn.setAttribute === "function") {
            setupBtn.setAttribute("data-setup-adapter-id", selected.id);
          }
        }
      });
    }

    if (openSetupBtn) {
      openSetupBtn.addEventListener("click", () => {
        const attrAdapterId =
          typeof openSetupBtn.getAttribute === "function"
            ? openSetupBtn.getAttribute("data-setup-adapter-id") || ""
            : "";
        openSetupForAdapter(attrAdapterId || uiState.selectedServerId);
      });
    }

    const setupAdapterButtons = document.querySelectorAll("[data-setup-adapter-id]");
    setupAdapterButtons.forEach((btn) => {
      if (btn === openSetupBtn) return;
      btn.addEventListener("click", () => {
        const adapterId = btn.getAttribute("data-setup-adapter-id") || "";
        if (adapterId) openSetupForAdapter(adapterId);
      });
    });

    const signOutButtons = document.querySelectorAll("[data-signout-adapter-id]");
    signOutButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const adapterId = btn.getAttribute("data-signout-adapter-id") || "";
        if (adapterId) {
          remoteSync.signOutAdapter(adapterId).catch((e) => safeLogError("[Reading Sync]", e));
        }
      });
    });

    const pauseButtons = document.querySelectorAll("[data-pause-adapter-id]");
    pauseButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const adapterId = btn.getAttribute("data-pause-adapter-id") || "";
        if (adapterId) {
          remoteSync
            .toggleServerEnabled(adapterId)
            .catch((e) => safeLogError("[Reading Sync]", e));
        }
      });
    });

    if (setupCancelBtn) {
      setupCancelBtn.addEventListener("click", () => {
        uiState.showQuickSetup = false;
        uiState.quickSetupError = "";
        renderPanel();
        focusElementById("lrs-open-setup-btn");
      });
    }

    const setupKeepEl = document.getElementById("lrs-setup-keep-signed-in");
    if (setupKeepEl) {
      setupKeepEl.addEventListener("change", () => {
        const checked = Boolean(setupKeepEl.checked);
        uiState.quickSetupKeepSignedIn = checked;
        uiState.keepSignedIn = checked;
        const trustNoteEl = document.getElementById("lrs-setup-trust-note");
        if (trustNoteEl) {
          const activeAdapter =
            getRemoteAdapterById(uiState.quickSetupAdapterId) ||
            getRemoteAdapterById(uiState.selectedServerId) ||
            getPreferredRemoteAdapter();
          const qs = (activeAdapter && activeAdapter.quickSetup) || uiState.quickSetup || {};
          trustNoteEl.textContent = checked
            ? qs.trustNote || qs.note || DEFAULT_PERSIST_TRUST_NOTE
            : SESSION_ONLY_TRUST_NOTE;
        }
      });
    }

    const triggerQuickSetupSave = () => {
      const activeAdapter =
        getRemoteAdapterById(uiState.quickSetupAdapterId) ||
        getRemoteAdapterById(uiState.selectedServerId) ||
        getPreferredRemoteAdapter();
      const adapterId = activeAdapter ? activeAdapter.id : "grimmory";
      const { values, keepSignedIn } = readQuickSetupFormValues(activeAdapter);
      remoteSync
        .saveQuickSetup(adapterId, values, keepSignedIn)
        .catch((e) => safeLogError("[Reading Sync]", e));
    };

    const setupForm = document.getElementById("lrs-setup-form");
    if (setupForm) {
      setupForm.addEventListener("submit", (e) => {
        if (e && typeof e.preventDefault === "function") e.preventDefault();
        if (!uiState.busy) {
          triggerQuickSetupSave();
        }
      });
    }

    if (setupSaveBtn && (!setupForm || setupSaveBtn.type !== "submit")) {
      setupSaveBtn.addEventListener("click", triggerQuickSetupSave);
    }

    if (!setupForm) {
      const setupInputs = [
        document.getElementById("lrs-setup-url"),
        document.getElementById("lrs-setup-username"),
        document.getElementById("lrs-setup-password")
      ];
      for (const input of setupInputs) {
        if (!input) continue;
        input.addEventListener("keydown", (e) => {
          if (e && e.key === "Enter") {
            e.preventDefault();
            if (!uiState.busy) {
              triggerQuickSetupSave();
            }
          }
        });
      }
    }

    const syncButtons = document.querySelectorAll("[data-remote-sync-id], #lrs-sync-btn");
    const seenSyncBtns = new Set();
    syncButtons.forEach((btn) => {
      if (seenSyncBtns.has(btn)) return;
      seenSyncBtns.add(btn);
      btn.addEventListener("click", () => {
        const adapterId = btn.getAttribute("data-remote-sync-id") || undefined;
        remoteSync
          .runRemoteSync({ silent: false, adapterId, fromPanel: true })
          .catch((e) => safeLogError("[Reading Sync]", e));
      });
    });

    const previewButtons = document.querySelectorAll("[data-remote-preview-id]");
    previewButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const adapterId = btn.getAttribute("data-remote-preview-id") || undefined;
        remoteSync
          .runRemoteSync({ silent: false, dryRun: true, adapterId, fromPanel: true })
          .catch((e) => safeLogError("[Reading Sync]", e));
      });
    });

    if (previewBtn) {
      previewBtn.addEventListener("click", () => {
        remoteSync
          .runRemoteSync({ silent: false, dryRun: true, fromPanel: true })
          .catch((e) => safeLogError("[Reading Sync]", e));
      });
    }

    if (previewDismissBtn) {
      previewDismissBtn.addEventListener("click", () => {
        uiState.preview = null;
        uiState.previewFilterQuery = "";
        runtimeState.pendingFilePayloads = null;
        clearPendingPreviewCache();
        runtimeState.selectedBookIds = new Set();
        uiState.statusText = "Preview discarded — no changes were made to Logseq.";
        uiState.statusLevel = "info";
        renderPanel();
      });
    }

    if (confirmSyncBtn) {
      confirmSyncBtn.addEventListener("click", () => {
        remoteSync
          .confirmPendingPreview({ fromPanel: true })
          .catch((e) => safeLogError("[Reading Sync]", e));
      });
    }

    const previewFilterInput = document.getElementById("lrs-preview-filter");
    if (previewFilterInput) {
      previewFilterInput.addEventListener("input", () => {
        const rawQuery = String(previewFilterInput.value || "");
        uiState.previewFilterQuery = rawQuery;
        const query = rawQuery.trim().toLowerCase();
        const items = document.querySelectorAll(".lrs-preview-item");
        items.forEach((item) => {
          if (!item) return;
          const titleAttr =
            typeof item.getAttribute === "function"
              ? String(item.getAttribute("data-book-title") || "").toLowerCase()
              : "";
          const visible = !query || titleAttr.includes(query);
          if (item.style) {
            item.style.display = visible ? "" : "none";
          }
          item.hidden = !visible;
        });
      });
    }

    const selectAllCheckbox = document.getElementById("lrs-preview-select-all");
    if (selectAllCheckbox) {
      selectAllCheckbox.addEventListener("change", () => {
        if (!uiState.preview || !Array.isArray(uiState.preview.syncedBooks)) return;
        const checked = Boolean(selectAllCheckbox.checked);
        const query = String(uiState.previewFilterQuery || "").trim().toLowerCase();
        if (!query) {
          runtimeState.selectedBookIds = new Set();
        }
        const matchedIds = new Set();
        for (const book of uiState.preview.syncedBooks) {
          const titleLower = String((book && (book.title || book.pageName)) || "").toLowerCase();
          if (query && !titleLower.includes(query)) continue;
          book.selected = checked;
          const id = normalizeBookId(book && book.externalBookId);
          if (id) {
            matchedIds.add(id);
            if (checked) runtimeState.selectedBookIds.add(id);
            else runtimeState.selectedBookIds.delete(id);
          }
        }
        const rowBoxes = document.querySelectorAll(".lrs-preview-checkbox");
        rowBoxes.forEach((box) => {
          if (!query) {
            box.checked = checked;
            return;
          }
          const rawId =
            typeof box.getAttribute === "function"
              ? normalizeBookId(box.getAttribute("data-preview-book-id") || "")
              : "";
          if (rawId && matchedIds.has(rawId)) {
            box.checked = checked;
          }
        });
        updateConfirmButtonInPlace();
      });
    }

    const previewCheckboxes = document.querySelectorAll(".lrs-preview-checkbox");
    previewCheckboxes.forEach((checkbox) => {
      checkbox.addEventListener("change", () => {
        if (!uiState.preview || !Array.isArray(uiState.preview.syncedBooks)) return;
        const rawId =
          typeof checkbox.getAttribute === "function"
            ? checkbox.getAttribute("data-preview-book-id") || ""
            : "";
        const idxAttr =
          !rawId && typeof checkbox.getAttribute === "function"
            ? checkbox.getAttribute("data-book-index") || checkbox.getAttribute("data-index")
            : null;
        const bookId = normalizeBookId(rawId);
        let idx = idxAttr !== null && idxAttr !== "" ? Number(idxAttr) : -1;
        if (!(idx >= 0 && idx < uiState.preview.syncedBooks.length) && bookId) {
          idx = uiState.preview.syncedBooks.findIndex(
            (b) => normalizeBookId(b && b.externalBookId) === bookId
          );
        }
        if (idx >= 0 && idx < uiState.preview.syncedBooks.length) {
          const target = uiState.preview.syncedBooks[idx];
          const checked = Boolean(checkbox.checked);
          target.selected = checked;
          const targetId = normalizeBookId(target.externalBookId) || bookId;
          if (targetId) {
            if (checked) {
              runtimeState.selectedBookIds.add(targetId);
            } else {
              runtimeState.selectedBookIds.delete(targetId);
            }
          }
          updateConfirmButtonInPlace();
        }
      });
    });

    const ignoreButtons = document.querySelectorAll(".lrs-preview-ignore-btn");
    ignoreButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!uiState.preview || !Array.isArray(uiState.preview.syncedBooks)) return;
        const rawId =
          typeof btn.getAttribute === "function"
            ? btn.getAttribute("data-ignore-book-id") || ""
            : "";
        const rawTitle =
          typeof btn.getAttribute === "function"
            ? btn.getAttribute("data-ignore-book-title") || ""
            : "";
        const bookId = normalizeBookId(rawId);
        let idx = -1;
        if (bookId) {
          idx = uiState.preview.syncedBooks.findIndex(
            (b) => normalizeBookId(b && b.externalBookId) === bookId
          );
        }
        if (idx === -1 && !bookId && typeof btn.getAttribute === "function") {
          const idxAttr = btn.getAttribute("data-book-index") || btn.getAttribute("data-index");
          if (idxAttr !== null && idxAttr !== "") idx = Number(idxAttr);
        }
        if (idx >= 0 && idx < uiState.preview.syncedBooks.length) {
          const book = uiState.preview.syncedBooks[idx];
          const id = normalizeBookId(book.externalBookId) || bookId;
          const title = String(
            rawTitle || book.title || book.pageName || id || "Untitled Book"
          ).trim();
          if (id) {
            stateStore.ignoreBook(id, title);
          }
          uiState.preview.syncedBooks.splice(idx, 1);
          runtimeState.selectedBookIds.delete(id);
          recomputePreviewTotals(uiState.preview);
          uiState.statusText = `Ignored "${title}". Future syncs will skip it.`;
          uiState.statusLevel = "info";
          renderPanel();
        }
      });
    });

    const clearIgnoredBtn = document.getElementById("lrs-clear-ignored-btn");
    if (clearIgnoredBtn) {
      clearIgnoredBtn.addEventListener("click", () => {
        stateStore.clearIgnoredBooks();
      });
    }

    const fullResyncButtons = document.querySelectorAll("[data-full-resync-id]");
    fullResyncButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const adapterId = btn.getAttribute("data-full-resync-id") || undefined;
        remoteSync
          .runRemoteSync({ silent: false, fullResync: true, adapterId, fromPanel: true })
          .catch((e) => safeLogError("[Reading Sync]", e));
      });
    });

    const fullResyncBtn = document.getElementById("lrs-full-resync-btn");
    if (fullResyncBtn) {
      fullResyncBtn.addEventListener("click", () => {
        remoteSync
          .runRemoteSync({ silent: false, fullResync: true, fromPanel: true })
          .catch((e) => safeLogError("[Reading Sync]", e));
      });
    }

    const resetTombstonesBtn = document.getElementById("lrs-reset-tombstones-btn");
    if (resetTombstonesBtn) {
      resetTombstonesBtn.addEventListener("click", () => {
        stateStore.resetTombstones();
      });
    }

    const fileSourceSelect = document.getElementById("lrs-file-source-select");
    if (fileSourceSelect) {
      fileSourceSelect.addEventListener("change", () => {
        const nextSource = String(fileSourceSelect.value || "auto").trim() || "auto";
        uiState.selectedFileSource = nextSource;
        const guideEl = document.getElementById("lrs-import-guide");
        if (guideEl) {
          guideEl.textContent = getImportGuideForSource(registry, nextSource);
        }
        const unifiedInput = document.getElementById("lrs-file-input-unified");
        if (unifiedInput) {
          const nextAccept = getUnifiedAcceptString(registry, nextSource);
          if (typeof unifiedInput.setAttribute === "function") {
            unifiedInput.setAttribute("accept", nextAccept);
          } else {
            unifiedInput.accept = nextAccept;
          }
        }
      });
    }

    const unifiedImportBtn = document.getElementById("lrs-import-file-btn");
    if (unifiedImportBtn) {
      unifiedImportBtn.addEventListener("click", () => {
        triggerUnifiedFilePicker();
      });
    }

    const importFolderBtn = document.getElementById("lrs-import-folder-btn");
    const folderInput = document.getElementById("lrs-folder-input-unified");
    if (importFolderBtn && folderInput) {
      importFolderBtn.addEventListener("click", () => {
        folderInput.value = "";
        folderInput.onchange = async () => {
          const files = Array.from(folderInput.files || []);
          if (files.length === 0) return;
          try {
            await pipeline.handleFolderOrDropImport(files, { fromFolder: true });
          } catch (err) {
            safeLogError("[Reading Sync] Folder import failed:", err);
          }
        };
        folderInput.click();
      });
    }

    const dropzone = document.getElementById("lrs-dropzone");
    if (dropzone) {
      const setDragOver = (active) => {
        if (dropzone.classList && typeof dropzone.classList.toggle === "function") {
          dropzone.classList.toggle("lrs-dropzone-active", active);
        }
        if (typeof dropzone.setAttribute === "function") {
          dropzone.setAttribute("data-dragover", active ? "true" : "false");
        }
      };
      dropzone.addEventListener("dragenter", (e) => {
        if (e && typeof e.preventDefault === "function") e.preventDefault();
        setDragOver(true);
      });
      dropzone.addEventListener("dragover", (e) => {
        if (e && typeof e.preventDefault === "function") e.preventDefault();
        setDragOver(true);
      });
      dropzone.addEventListener("dragleave", (e) => {
        if (e && typeof e.preventDefault === "function") e.preventDefault();
        setDragOver(false);
      });
      dropzone.addEventListener("drop", (e) => {
        if (e && typeof e.preventDefault === "function") e.preventDefault();
        setDragOver(false);
        const dt = e && e.dataTransfer ? e.dataTransfer : null;
        pipeline
          .extractFilesFromDataTransfer(dt)
          .then(({ files, hasDirectory }) => {
            if (files.length === 0) return;
            return pipeline.handleFolderOrDropImport(files, {
              fromDrop: true,
              fromFolder: hasDirectory || files.length > 1
            });
          })
          .catch((err) => safeLogError("[Reading Sync] Drop import failed:", err));
      });
    }

    const remoteTestButtons = document.querySelectorAll("[data-remote-test-id]");
    remoteTestButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const adapterId = btn.getAttribute("data-remote-test-id") || undefined;
        remoteSync
          .testRemoteConnection({ adapterId, fromPanel: true })
          .catch((e) => safeLogError("[Reading Sync]", e));
      });
    });

    if (testBtn) {
      testBtn.addEventListener("click", () => {
        remoteSync
          .testRemoteConnection({ fromPanel: true })
          .catch((e) => safeLogError("[Reading Sync]", e));
      });
    }

    const bookButtons = document.querySelectorAll(".lrs-book-item[data-page-name]");
    bookButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const pageName = btn.getAttribute("data-page-name");
        if (pageName) {
          navigateToBookPage(pageName).catch((e) => safeLogError("[Reading Sync]", e));
        }
      });
    });

    if (settingsBtn) {
      settingsBtn.addEventListener("click", () => {
        closePanel();
        if (api && typeof api.showSettingsUI === "function") {
          api.showSettingsUI();
        }
      });
    }
  }

  function onKeyDown(e) {
    if (!e) return;
    if (e.key === "Escape") {
      if (uiState.showQuickSetup) {
        if (typeof e.preventDefault === "function") e.preventDefault();
        uiState.showQuickSetup = false;
        uiState.quickSetupError = "";
        renderPanel();
        focusElementById("lrs-open-setup-btn");
        return;
      }
      closePanel();
      return;
    }
    if (e.key === "Tab" && typeof document !== "undefined") {
      const panel = document.getElementById("lrs-panel");
      if (!panel) return;
      const focusables = getFocusableElements(panel);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      const inside =
        active && typeof panel.contains === "function"
          ? panel.contains(active)
          : focusables.includes(active);

      if (e.shiftKey) {
        if (!inside || active === first) {
          if (typeof e.preventDefault === "function") e.preventDefault();
          if (typeof last.focus === "function") last.focus();
        }
      } else if (!inside || active === last) {
        if (typeof e.preventDefault === "function") e.preventDefault();
        if (typeof first.focus === "function") first.focus();
      }
    }
  }

  function unbindKeyDown() {
    if (keydownBound && typeof document !== "undefined") {
      document.removeEventListener("keydown", onKeyDown);
      keydownBound = false;
    }
  }

  function renderPanel() {
    refreshAdapterDescriptors();
    if (typeof document === "undefined") return;
    const root = document.getElementById("lrs-root");
    if (!root) return;

    if (!document.getElementById("lrs-iframe-styles")) {
      const styleEl = document.createElement("style");
      styleEl.id = "lrs-iframe-styles";
      styleEl.textContent = typeof ui.getIframeStyles === "function" ? ui.getIframeStyles() : "";
      document.head.appendChild(styleEl);
    }

    ensureLiveRegion();

    const saved = captureQuickSetupInputs();
    const activeElId = document.activeElement && document.activeElement.id;

    root.innerHTML = ui.renderPanelHtml(uiState);
    bindPanelEvents();
    announceStatus(uiState.statusText);

    if (uiState.showQuickSetup) {
      const activeAdapter =
        getRemoteAdapterById(uiState.quickSetupAdapterId) || getPreferredRemoteAdapter();
      const fields =
        activeAdapter && activeAdapter.quickSetup && Array.isArray(activeAdapter.quickSetup.fields)
          ? activeAdapter.quickSetup.fields
          : [];
      for (const field of fields) {
        if (!field || !field.id) continue;
        const secretVal = saved.secrets && saved.secrets[field.id];
        if (!secretVal) continue;
        const el =
          document.getElementById(`lrs-setup-field-${field.id}`) ||
          (typeof document.querySelector === "function"
            ? document.querySelector(`[data-setup-field="${field.id}"]`)
            : null);
        if (el) el.value = secretVal;
      }
      const passInput = document.getElementById("lrs-setup-password");
      if (passInput && saved.password) {
        passInput.value = saved.password;
      }
      if (activeElId) {
        const nextFocus = document.getElementById(activeElId);
        if (nextFocus && typeof nextFocus.focus === "function") {
          nextFocus.focus();
        }
      }
    }

    if (!keydownBound) {
      document.addEventListener("keydown", onKeyDown);
      keydownBound = true;
    }
  }

  function closePanel() {
    panelOpen = false;
    if (api && typeof api.hideMainUI === "function") {
      api.hideMainUI({ restoreEditingCursor: true });
    }
  }

  function openPanel() {
    panelOpen = true;
    renderPanel();
    if (api && typeof api.showMainUI === "function") {
      api.showMainUI({ autoFocus: true });
    }
    focusPrimaryPanelControl();
  }

  function togglePanel() {
    if (api && typeof api.isMainUIVisible === "boolean") {
      panelOpen = api.isMainUIVisible;
    }
    panelOpen = !panelOpen;
    renderPanel();
    if (api && typeof api.toggleMainUI === "function") {
      api.toggleMainUI();
    } else if (api && typeof api.showMainUI === "function") {
      api.showMainUI({ autoFocus: true });
    }
    if (panelOpen) {
      focusPrimaryPanelControl();
    }
  }

  return {
    isPanelOpen,
    setPanelOpen,
    setActiveTab,
    renderPanel,
    bindPanelEvents,
    openPanel,
    closePanel,
    togglePanel,
    onKeyDown,
    unbindKeyDown,
    getFocusableElements,
    focusPrimaryPanelControl,
    recomputePreviewTotals,
    formatPreviewTotalsText,
    updateConfirmButtonInPlace,
    buildPreviewState,
    readQuickSetupFormValues,
    captureQuickSetupInputs,
    triggerUnifiedFilePicker,
    triggerFilePicker,
    ensureLiveRegion,
    announceStatus,
    updateStatusInPlace,
    createProgressHandler,
    refreshAdapterDescriptors,
    applyTheme,
    syncThemeFromHost,
    navigateToBookPage
  };
}

export { createPanelController };
