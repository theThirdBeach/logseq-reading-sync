import {
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_BATCH_BYTES,
  getUtf8ByteLength,
  createAbortControllerSafe,
  getOrderedFileAdapters,
  appendAll,
  formatBookTitlesHint,
  formatStats
} from "./constants.js";
import {
  filterFolderFiles,
  computeSettingsHash,
  formatSupportedAppsList
} from "./settings-schema.js";

function createImportPipeline({
  api,
  registry,
  engine,
  uiState,
  runtimeState,
  stateStore,
  getSettings,
  notify,
  clearPendingPreviewCache,
  getPanelController
}) {
  async function readEntryFilesRecursive(entry, out) {
    if (!entry) return;
    if (entry.isFile && typeof entry.file === "function") {
      await new Promise((resolve) => {
        entry.file(
          (file) => {
            if (file) out.push(file);
            resolve();
          },
          () => resolve()
        );
      });
      return;
    }
    if (entry.isDirectory && typeof entry.createReader === "function") {
      const reader = entry.createReader();
      let batch;
      do {
        batch = await new Promise((resolve) => {
          reader.readEntries(
            (entries) => resolve(Array.isArray(entries) ? entries : []),
            () => resolve([])
          );
        });
        for (const child of batch) {
          await readEntryFilesRecursive(child, out);
        }
      } while (batch.length > 0);
    }
  }

  async function extractFilesFromDataTransfer(dt) {
    if (!dt) return { files: [], hasDirectory: false };
    const items = dt.items ? Array.from(dt.items) : [];
    const entries = items
      .map((item) =>
        item && typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null
      )
      .filter(Boolean);
    if (entries.length > 0) {
      const hasDirectory = entries.some((e) => Boolean(e && e.isDirectory));
      const collected = [];
      for (const entry of entries) {
        await readEntryFilesRecursive(entry, collected);
      }
      return { files: collected, hasDirectory };
    }
    return { files: Array.from(dt.files || []).filter(Boolean), hasDirectory: false };
  }

  async function handleFolderOrDropImport(files, opts = {}) {
    const panel = getPanelController();
    const rawFiles = Array.from(files || []).filter(Boolean);
    if (rawFiles.length === 0) return null;
    const shouldFilter = Boolean(opts.fromFolder || opts.filterNoise);
    let targetFiles = rawFiles;
    let skippedCount = 0;
    if (shouldFilter) {
      const filtered = filterFolderFiles(rawFiles);
      targetFiles = filtered.kept;
      skippedCount = filtered.skippedCount;
      if (targetFiles.length === 0) {
        const msg =
          skippedCount > 0
            ? `No supported highlight files found in folder (skipped ${skippedCount} non-highlight file${
                skippedCount === 1 ? "" : "s"
              }).`
            : "No highlight files found in folder.";
        uiState.statusText = msg;
        uiState.statusLevel = "info";
        panel.renderPanel();
        return {
          booksProcessed: 0,
          added: 0,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0,
          skippedDeleted: 0,
          skippedNoiseFiles: skippedCount,
          errors: []
        };
      }
    }
    const importOpts = {
      dryRun: true,
      fromPanel: true,
      fromDrop: Boolean(opts.fromDrop),
      fromFolder: Boolean(opts.fromFolder)
    };
    const selected = String(uiState.selectedFileSource || "auto").trim() || "auto";
    const result =
      selected !== "auto"
        ? await importFilesWithAdapter(selected, targetFiles, importOpts)
        : await autoDetectAndImportFiles(targetFiles, importOpts);
    if (result && typeof result === "object" && skippedCount > 0) {
      result.skippedNoiseFiles = skippedCount;
    }
    return result;
  }

  async function commitFilePayloads(pending, opts = {}) {
    const panel = getPanelController();
    const notifyOpts = {
      fromPanel: Boolean(opts && opts.fromPanel),
      forceToast: Boolean(opts && opts.forceToast)
    };
    const hasExplicitSelectedIds = Boolean(opts && Array.isArray(opts.selectedBookIds));
    const explicitSelectedIds = hasExplicitSelectedIds ? opts.selectedBookIds : null;
    const providedPrefetchedState =
      opts && opts.prefetchedState && typeof opts.prefetchedState === "object"
        ? opts.prefetchedState
        : null;
    if (runtimeState.syncInProgress) {
      await notify("Reading Sync is already running.", "info", notifyOpts);
      return null;
    }
    const myEpoch = runtimeState.graphEpoch;
    const controller = createAbortControllerSafe();
    runtimeState.activeAbortController = controller;
    const shouldAbort = () =>
      runtimeState.graphEpoch !== myEpoch || Boolean(controller && controller.signal.aborted);

    runtimeState.syncInProgress = true;
    uiState.busy = true;
    uiState.warnings = stateStore.mergeStorageWarnings([]);
    uiState.errors = [];
    uiState.statusLevel = "info";
    uiState.statusText = `Importing ${pending.adapterName}…`;
    panel.renderPanel();

    const settings = getSettings();
    const ignoredBookIds = Array.from(stateStore.getIgnoredBookIdSet());
    const tombstoneIds = stateStore.getTombstoneSetForSettings(settings);
    const onProgress = panel.createProgressHandler("Importing");

    try {
      const stats = await engine.syncPayloads(api, pending.payloads, settings, {
        dryRun: false,
        shouldAbort,
        onProgress,
        selectedBookIds: hasExplicitSelectedIds ? explicitSelectedIds : undefined,
        ignoredBookIds: ignoredBookIds.length > 0 ? ignoredBookIds : undefined,
        tombstoneSyncIds: tombstoneIds || undefined,
        prefetchedState: providedPrefetchedState || undefined
      });
      const allErrors = [...(pending.fileErrors || []), ...(stats.errors || [])];
      stats.errors = allErrors;
      uiState.warnings = stateStore.mergeStorageWarnings(stats.warnings || []);
      uiState.errors = allErrors;

      if (stats.aborted || runtimeState.graphEpoch !== myEpoch) {
        uiState.preview = null;
        uiState.previewFilterQuery = "";
        runtimeState.pendingFilePayloads = null;
        clearPendingPreviewCache();
        runtimeState.selectedBookIds = new Set();
        uiState.statusText = "Import cancelled.";
        uiState.statusLevel = "warning";
        return stats;
      }

      uiState.preview = null;
      runtimeState.pendingFilePayloads = null;
      clearPendingPreviewCache();
      runtimeState.selectedBookIds = new Set();

      if (stateStore.recordTombstones(stats.syncedEntryIds)) {
        stateStore.saveTombstones();
      }
      const manifest = stateStore.buildHistoryManifest(stats);
      stateStore.recordSyncHistory({
        source: pending.adapterName,
        added: stats.added,
        updated: stats.updated,
        unchanged: stats.unchanged,
        skippedLocalEdit: stats.skippedLocalEdit,
        skippedDeleted: stats.skippedDeleted,
        bookCount: stats.booksProcessed,
        ok: allErrors.length === 0,
        error: allErrors.length > 0 ? allErrors[0] : undefined,
        ...(manifest || {})
      });

      const timeStr = new Date().toLocaleTimeString();
      const summary = formatStats(`Imported ${pending.adapterName}`, stats);
      const bookTitlesHint = formatBookTitlesHint(stats.syncedBooks, 3);
      uiState.lastSyncedAt = timeStr;
      uiState.lastSummary = `${summary} · ${timeStr}`;
      uiState.statusText =
        allErrors.length > 0 ? "Import finished with warnings." : "Import complete.";
      uiState.statusLevel = allErrors.length > 0 ? "warning" : "success";
      if (allErrors.length === 0) {
        stateStore.setHasCompletedManualSync(true);
      }
      stateStore.recordSyncedBooks(stats.syncedBooks);
      stateStore.savePersistedState();
      stats.warnings = stateStore.mergeStorageWarnings(stats.warnings || []);
      uiState.warnings = stats.warnings;

      const toastMsg =
        stats.added > 0 && bookTitlesHint
          ? `Reading Sync — Imported ${stats.added} new note${
              stats.added === 1 ? "" : "s"
            } in ${bookTitlesHint}`
          : `Reading Sync — ${summary}`;
      await notify(toastMsg, allErrors.length > 0 ? "warning" : "success", notifyOpts);
      return stats;
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      stateStore.recordSyncHistory({
        source: pending.adapterName,
        added: 0,
        updated: 0,
        unchanged: 0,
        skippedLocalEdit: 0,
        skippedDeleted: 0,
        bookCount: 0,
        ok: false,
        error: msg
      });
      stateStore.savePersistedState();
      uiState.statusText = "Import failed.";
      uiState.statusLevel = "error";
      uiState.lastSummary = msg;
      uiState.errors = [msg];
      await notify(`Reading Sync import failed: ${msg}`, "error", notifyOpts);
      throw err;
    } finally {
      runtimeState.syncInProgress = false;
      runtimeState.activeAbortController = null;
      uiState.busy = false;
      panel.renderPanel();
    }
  }

  function shouldBypassEmptyDropOrFolderPreview(opts, stats, allErrors) {
    const isDropOrFolder = Boolean(opts && (opts.fromDrop === true || opts.fromFolder === true));
    if (!isDropOrFolder) return false;
    const actionableCount = (Number(stats && stats.added) || 0) + (Number(stats && stats.updated) || 0);
    const hasWarnings = Boolean(stats && Array.isArray(stats.warnings) && stats.warnings.length > 0);
    return (
      actionableCount === 0 &&
      allErrors.length === 0 &&
      !hasWarnings &&
      (Number(stats && stats.booksProcessed) || 0) > 0
    );
  }

  async function autoDetectAndImportFiles(files, opts = {}) {
    const panel = getPanelController();
    const isDryRun = Boolean(opts && opts.dryRun === true);
    const notifyOpts = {
      fromPanel: Boolean(opts && opts.fromPanel),
      forceToast: Boolean(opts && opts.forceToast)
    };

    if (runtimeState.syncInProgress) {
      await notify("Reading Sync is already running.", "info", notifyOpts);
      return null;
    }

    const fileList = Array.from(files || []).filter(Boolean);
    if (fileList.length === 0) return null;

    runtimeState.pendingFilePayloads = null;
    clearPendingPreviewCache();
    uiState.preview = null;
    runtimeState.selectedBookIds = new Set();

    const declaredBatchBytes = fileList.reduce(
      (sum, f) => sum + (f && typeof f.size === "number" && f.size > 0 ? f.size : 0),
      0
    );
    if (declaredBatchBytes > MAX_IMPORT_BATCH_BYTES) {
      const msg = `Selected files total ${(declaredBatchBytes / (1024 * 1024)).toFixed(
        1
      )} MB, which exceeds the 50 MB per-batch import limit. Please import them in smaller batches.`;
      uiState.errors = [msg];
      uiState.statusText = "Import failed.";
      uiState.statusLevel = "error";
      uiState.lastSummary = msg;
      panel.renderPanel();
      await notify(`Reading Sync import failed: ${msg}`, "error", notifyOpts);
      return {
        booksProcessed: 0,
        added: 0,
        updated: 0,
        unchanged: 0,
        skippedLocalEdit: 0,
        skippedDeleted: 0,
        errors: [msg]
      };
    }

    const myEpoch = runtimeState.graphEpoch;
    const controller = createAbortControllerSafe();
    runtimeState.activeAbortController = controller;
    const shouldAbort = () =>
      runtimeState.graphEpoch !== myEpoch || Boolean(controller && controller.signal.aborted);

    runtimeState.syncInProgress = true;
    uiState.busy = true;
    uiState.warnings = stateStore.mergeStorageWarnings([]);
    uiState.errors = [];
    uiState.statusLevel = "info";
    uiState.statusText =
      fileList.length === 1
        ? `${isDryRun ? "Detecting format of" : "Importing"} ${fileList[0].name || "file"}…`
        : `${isDryRun ? "Detecting formats of" : "Importing"} ${fileList.length} files…`;
    panel.renderPanel();

    const settings = getSettings();
    const ignoredBookIds = Array.from(stateStore.getIgnoredBookIdSet());
    const tombstoneIds = stateStore.getTombstoneSetForSettings(settings);
    const orderedAdapters = getOrderedFileAdapters(registry);
    const grouped = new Map();
    const combinedPayloads = [];
    const errors = [];
    let totalReadBytes = 0;
    const onProgress = panel.createProgressHandler(isDryRun ? "Previewing" : "Importing");

    try {
      for (let i = 0; i < fileList.length; i++) {
        const file = fileList[i];
        if (shouldAbort()) break;
        const fileName = String((file && file.name) || "import.txt");
        panel.updateStatusInPlace(`Checking ${fileName} (${i + 1}/${fileList.length})…`, "info");
        try {
          const size = file && typeof file.size === "number" ? file.size : 0;
          if (size > MAX_IMPORT_FILE_BYTES) {
            throw new Error(
              `File is too large (${(size / (1024 * 1024)).toFixed(
                1
              )} MB). Maximum allowed size is 25 MB.`
            );
          }
          if (!file || typeof file.text !== "function") {
            throw new Error("Could not read file contents.");
          }
          const fileText = await file.text();
          const fileBytesCount = getUtf8ByteLength(fileText);
          if (fileBytesCount > MAX_IMPORT_FILE_BYTES) {
            throw new Error("File contents exceed the 25 MB safety limit.");
          }
          totalReadBytes += fileBytesCount;
          if (totalReadBytes > MAX_IMPORT_BATCH_BYTES) {
            throw new Error(
              "Selected files exceed the 50 MB per-batch import limit. Please import them in smaller batches."
            );
          }

          const matchedAdapter = orderedAdapters.find(
            (a) => a && typeof a.canHandleFile === "function" && a.canHandleFile(fileName, fileText)
          );
          if (!matchedAdapter) {
            throw new Error(
              `Could not recognize this file format. Supported apps: ${formatSupportedAppsList(
                registry
              )}. You can also choose the app manually from the dropdown.`
            );
          }

          let fileBytes;
          if (matchedAdapter.readAsBinary === true && typeof file.arrayBuffer === "function") {
            const buf = await file.arrayBuffer();
            if (buf && buf.byteLength > MAX_IMPORT_FILE_BYTES) {
              throw new Error("Binary file contents exceed the 25 MB safety limit.");
            }
            fileBytes = new Uint8Array(buf);
          }

          if (!grouped.has(matchedAdapter.id)) {
            grouped.set(matchedAdapter.id, { adapter: matchedAdapter, items: [] });
          }
          grouped.get(matchedAdapter.id).items.push({ fileName, fileText, fileBytes });
        } catch (fileErr) {
          errors.push(
            `${fileName}: ${fileErr && fileErr.message ? fileErr.message : String(fileErr)}`
          );
        }
      }

      const matchedAdapterNames = [];
      for (const { adapter, items } of grouped.values()) {
        if (shouldAbort()) break;
        matchedAdapterNames.push(adapter.name || adapter.id);
        for (const item of items) {
          if (shouldAbort()) break;
          try {
            const payloads = await adapter.fetch({
              settings,
              fileName: item.fileName,
              fileText: item.fileText,
              fileBytes: item.fileBytes,
              logger: console
            });
            if (Array.isArray(payloads)) {
              appendAll(combinedPayloads, payloads);
            }
          } catch (parseErr) {
            errors.push(
              `${item.fileName}: ${
                parseErr && parseErr.message ? parseErr.message : String(parseErr)
              }`
            );
          }
        }
      }

      if (shouldAbort()) {
        runtimeState.pendingFilePayloads = null;
        clearPendingPreviewCache();
        uiState.preview = null;
        runtimeState.selectedBookIds = new Set();
        uiState.statusText = "Import cancelled.";
        uiState.statusLevel = "warning";
        return {
          booksProcessed: 0,
          added: 0,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0,
          skippedDeleted: 0,
          aborted: true,
          errors
        };
      }

      if (combinedPayloads.length === 0) {
        runtimeState.pendingFilePayloads = null;
        clearPendingPreviewCache();
        uiState.preview = null;
        runtimeState.selectedBookIds = new Set();
        uiState.errors = errors;
        if (errors.length > 0) {
          uiState.statusText = "Import failed.";
          uiState.statusLevel = "error";
          uiState.lastSummary = errors[0];
          await notify(`Reading Sync import failed: ${errors[0]}`, "error", notifyOpts);
        } else {
          uiState.statusText = "No highlights or notes found in selected file(s).";
          uiState.statusLevel = "info";
          uiState.lastSummary = fileList
            .map((f) => f.name)
            .filter(Boolean)
            .join(", ");
          await notify(
            "Reading Sync: no highlights or notes found in selected file(s).",
            "info",
            notifyOpts
          );
        }
        return {
          booksProcessed: 0,
          added: 0,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0,
          skippedDeleted: 0,
          errors
        };
      }

      const adapterLabel =
        matchedAdapterNames.length > 0 ? matchedAdapterNames.join(", ") : "Auto-Detect Import";
      const stats = await engine.syncPayloads(api, combinedPayloads, settings, {
        dryRun: isDryRun,
        shouldAbort,
        onProgress,
        ignoredBookIds: ignoredBookIds.length > 0 ? ignoredBookIds : undefined,
        tombstoneSyncIds: tombstoneIds || undefined
      });
      const allErrors = [...errors, ...(stats.errors || [])];
      stats.errors = allErrors;
      uiState.warnings = stateStore.mergeStorageWarnings(stats.warnings || []);
      uiState.errors = allErrors;

      if (stats.aborted) {
        runtimeState.pendingFilePayloads = null;
        clearPendingPreviewCache();
        uiState.preview = null;
        runtimeState.selectedBookIds = new Set();
        uiState.statusText = "Import cancelled.";
        uiState.statusLevel = "warning";
        return stats;
      }

      if (isDryRun) {
        const firstFileName = fileList[0] && fileList[0].name ? String(fileList[0].name) : "";
        const sourceLabel =
          fileList.length === 1 && firstFileName
            ? `${adapterLabel} (${firstFileName})`
            : `${adapterLabel} (${fileList.length} files)`;
        const adapterIdResolved =
          matchedAdapterNames.length === 1 ? Array.from(grouped.keys())[0] : "auto";

        if (shouldBypassEmptyDropOrFolderPreview(opts, stats, allErrors)) {
          runtimeState.pendingFilePayloads = null;
          clearPendingPreviewCache();
          uiState.preview = null;
          runtimeState.selectedBookIds = new Set();
          uiState.statusText = `Everything in ${sourceLabel} is already synced (${
            stats.unchanged || 0
          } already in Logseq — nothing new to import).`;
          uiState.statusLevel = "success";
          await notify(`Reading Sync: ${uiState.statusText}`, "success", notifyOpts);
          return {
            ...stats,
            sourceType: "file",
            sourceLabel,
            adapterId: adapterIdResolved,
            detectedAdapters: matchedAdapterNames,
            totalAdded: 0,
            totalUpdated: 0,
            skippedPreview: true
          };
        }

        const preview = panel.buildPreviewState(stats, {
          sourceType: "file",
          sourceLabel,
          adapterId: adapterIdResolved,
          detectedAdapters: matchedAdapterNames,
          errors: allErrors
        });
        runtimeState.pendingFilePayloads =
          preview.totalAdded + preview.totalUpdated > 0
            ? {
                adapterId: preview.adapterId,
                adapterName: adapterLabel,
                payloads: combinedPayloads,
                fileErrors: errors
              }
            : null;
        if (runtimeState.pendingFilePayloads && stats && stats.prefetchedState) {
          runtimeState.pendingPreviewCache = {
            prefetchedState: stats.prefetchedState,
            graphEpoch: myEpoch,
            settingsHash: computeSettingsHash(settings),
            sourceType: "file",
            adapterId: preview.adapterId
          };
        }
        uiState.preview = preview;
        uiState.statusText = `Preview ready (${adapterLabel}) — ${stats.added} new, ${
          stats.updated
        } updated across ${stats.booksProcessed} book${stats.booksProcessed === 1 ? "" : "s"}.`;
        uiState.statusLevel =
          allErrors.length > 0 || (stats.warnings && stats.warnings.length > 0)
            ? "warning"
            : "info";
        await notify(`Reading Sync: ${uiState.statusText}`, uiState.statusLevel, notifyOpts);
        return preview;
      }

      runtimeState.pendingFilePayloads = null;
      clearPendingPreviewCache();
      uiState.preview = null;
      runtimeState.selectedBookIds = new Set();
      if (stateStore.recordTombstones(stats.syncedEntryIds)) {
        stateStore.saveTombstones();
      }
      const manifest = stateStore.buildHistoryManifest(stats);
      stateStore.recordSyncHistory({
        source: adapterLabel,
        added: stats.added,
        updated: stats.updated,
        unchanged: stats.unchanged,
        skippedLocalEdit: stats.skippedLocalEdit,
        skippedDeleted: stats.skippedDeleted,
        bookCount: stats.booksProcessed,
        ok: allErrors.length === 0,
        error: allErrors.length > 0 ? allErrors[0] : undefined,
        ...(manifest || {})
      });

      const timeStr = new Date().toLocaleTimeString();
      const summary = formatStats(`Imported ${adapterLabel}`, stats);
      const bookTitlesHint = formatBookTitlesHint(stats.syncedBooks, 3);
      uiState.lastSyncedAt = timeStr;
      uiState.lastSummary = `${summary} · ${timeStr}`;
      uiState.statusText =
        allErrors.length > 0 ? "Import finished with warnings." : "Import complete.";
      uiState.statusLevel = allErrors.length > 0 ? "warning" : "success";
      if (allErrors.length === 0) {
        stateStore.setHasCompletedManualSync(true);
      }
      stateStore.recordSyncedBooks(stats.syncedBooks);
      stateStore.savePersistedState();
      stats.warnings = stateStore.mergeStorageWarnings(stats.warnings || []);
      uiState.warnings = stats.warnings;

      const toastMsg =
        stats.added > 0 && bookTitlesHint
          ? `Reading Sync — Imported ${stats.added} new note${
              stats.added === 1 ? "" : "s"
            } in ${bookTitlesHint}`
          : `Reading Sync — ${summary}`;
      await notify(toastMsg, allErrors.length > 0 ? "warning" : "success", notifyOpts);
      return stats;
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      uiState.statusText = "Import failed.";
      uiState.statusLevel = "error";
      uiState.lastSummary = msg;
      uiState.errors = [msg];
      await notify(`Reading Sync import failed: ${msg}`, "error", notifyOpts);
      throw err;
    } finally {
      runtimeState.syncInProgress = false;
      runtimeState.activeAbortController = null;
      uiState.busy = false;
      panel.renderPanel();
    }
  }

  async function importFilesWithAdapter(adapterId, files, opts = {}) {
    const panel = getPanelController();
    const isDryRun = Boolean(opts && opts.dryRun === true);
    const notifyOpts = {
      fromPanel: Boolean(opts && opts.fromPanel),
      forceToast: Boolean(opts && opts.forceToast)
    };

    if (runtimeState.syncInProgress) {
      await notify("Reading Sync is already running.", "info", notifyOpts);
      return null;
    }
    const adapter = registry.getAdapter(adapterId);
    if (!adapter) {
      throw new Error(`Adapter not found: ${adapterId}`);
    }

    const fileList = Array.from(files || []).filter(Boolean);
    if (fileList.length === 0) return null;

    runtimeState.pendingFilePayloads = null;
    clearPendingPreviewCache();
    uiState.preview = null;
    runtimeState.selectedBookIds = new Set();

    const declaredBatchBytes = fileList.reduce(
      (sum, f) => sum + (f && typeof f.size === "number" && f.size > 0 ? f.size : 0),
      0
    );
    if (declaredBatchBytes > MAX_IMPORT_BATCH_BYTES) {
      const msg = `Selected files total ${(declaredBatchBytes / (1024 * 1024)).toFixed(
        1
      )} MB, which exceeds the 50 MB per-batch import limit. Please import them in smaller batches.`;
      uiState.errors = [msg];
      uiState.statusText = "Import failed.";
      uiState.statusLevel = "error";
      uiState.lastSummary = msg;
      panel.renderPanel();
      await notify(`Reading Sync import failed: ${msg}`, "error", notifyOpts);
      return {
        booksProcessed: 0,
        added: 0,
        updated: 0,
        unchanged: 0,
        skippedLocalEdit: 0,
        skippedDeleted: 0,
        errors: [msg]
      };
    }

    const myEpoch = runtimeState.graphEpoch;
    const controller = createAbortControllerSafe();
    runtimeState.activeAbortController = controller;
    const shouldAbort = () =>
      runtimeState.graphEpoch !== myEpoch || Boolean(controller && controller.signal.aborted);

    runtimeState.syncInProgress = true;
    uiState.busy = true;
    uiState.warnings = stateStore.mergeStorageWarnings([]);
    uiState.errors = [];
    uiState.statusLevel = "info";
    uiState.statusText =
      fileList.length === 1
        ? `${isDryRun ? "Previewing" : "Importing"} ${fileList[0].name || "file"}…`
        : `${isDryRun ? "Previewing" : "Importing"} ${fileList.length} files…`;
    panel.renderPanel();

    const settings = getSettings();
    const ignoredBookIds = Array.from(stateStore.getIgnoredBookIdSet());
    const tombstoneIds = stateStore.getTombstoneSetForSettings(settings);
    const combinedPayloads = [];
    const errors = [];
    let totalReadBytes = 0;
    const onProgress = panel.createProgressHandler(isDryRun ? "Previewing" : "Importing");

    try {
      for (let i = 0; i < fileList.length; i++) {
        const file = fileList[i];
        if (shouldAbort()) break;
        const fileName = String((file && file.name) || "import.json");
        panel.updateStatusInPlace(
          `${isDryRun ? "Reading" : "Importing"} ${fileName} (${i + 1}/${fileList.length})…`,
          "info"
        );
        try {
          const size = file && typeof file.size === "number" ? file.size : 0;
          if (size > MAX_IMPORT_FILE_BYTES) {
            throw new Error(
              `File is too large (${(size / (1024 * 1024)).toFixed(
                1
              )} MB). Maximum allowed size is 25 MB.`
            );
          }
          if (!file || typeof file.text !== "function") {
            throw new Error("Could not read file contents.");
          }
          const fileText = await file.text();
          const fileBytes = getUtf8ByteLength(fileText);
          if (fileBytes > MAX_IMPORT_FILE_BYTES) {
            throw new Error("File contents exceed the 25 MB safety limit.");
          }
          totalReadBytes += fileBytes;
          if (totalReadBytes > MAX_IMPORT_BATCH_BYTES) {
            throw new Error(
              "Selected files exceed the 50 MB per-batch import limit. Please import them in smaller batches."
            );
          }
          let binaryBytes;
          if (adapter.readAsBinary === true && typeof file.arrayBuffer === "function") {
            const buf = await file.arrayBuffer();
            if (buf && buf.byteLength > MAX_IMPORT_FILE_BYTES) {
              throw new Error("Binary file contents exceed the 25 MB safety limit.");
            }
            binaryBytes = new Uint8Array(buf);
          }
          const payloads = await adapter.fetch({
            settings,
            fileName,
            fileText,
            fileBytes: binaryBytes,
            logger: console
          });
          if (Array.isArray(payloads)) {
            appendAll(combinedPayloads, payloads);
          }
        } catch (fileErr) {
          errors.push(
            `${fileName}: ${fileErr && fileErr.message ? fileErr.message : String(fileErr)}`
          );
        }
      }

      if (shouldAbort()) {
        runtimeState.pendingFilePayloads = null;
        clearPendingPreviewCache();
        uiState.preview = null;
        runtimeState.selectedBookIds = new Set();
        uiState.statusText = "Import cancelled.";
        uiState.statusLevel = "warning";
        return {
          booksProcessed: 0,
          added: 0,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0,
          skippedDeleted: 0,
          aborted: true,
          errors
        };
      }

      if (combinedPayloads.length === 0) {
        runtimeState.pendingFilePayloads = null;
        clearPendingPreviewCache();
        uiState.preview = null;
        runtimeState.selectedBookIds = new Set();
        uiState.errors = errors;
        if (errors.length > 0) {
          uiState.statusText = "Import failed.";
          uiState.statusLevel = "error";
          uiState.lastSummary = errors[0];
          await notify(`Reading Sync import failed: ${errors[0]}`, "error", notifyOpts);
        } else {
          uiState.statusText = "No highlights or notes found in selected file(s).";
          uiState.statusLevel = "info";
          uiState.lastSummary = fileList
            .map((f) => f.name)
            .filter(Boolean)
            .join(", ");
          await notify(
            "Reading Sync: no highlights or notes found in selected file(s).",
            "info",
            notifyOpts
          );
        }
        return {
          booksProcessed: 0,
          added: 0,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0,
          skippedDeleted: 0,
          errors
        };
      }

      const stats = await engine.syncPayloads(api, combinedPayloads, settings, {
        dryRun: isDryRun,
        shouldAbort,
        onProgress,
        ignoredBookIds: ignoredBookIds.length > 0 ? ignoredBookIds : undefined,
        tombstoneSyncIds: tombstoneIds || undefined
      });
      const allErrors = [...errors, ...(stats.errors || [])];
      stats.errors = allErrors;
      uiState.warnings = stateStore.mergeStorageWarnings(stats.warnings || []);
      uiState.errors = allErrors;

      if (stats.aborted) {
        runtimeState.pendingFilePayloads = null;
        clearPendingPreviewCache();
        uiState.preview = null;
        runtimeState.selectedBookIds = new Set();
        uiState.statusText = "Import cancelled.";
        uiState.statusLevel = "warning";
        return stats;
      }

      if (isDryRun) {
        const firstFileName = fileList[0] && fileList[0].name ? String(fileList[0].name) : "";
        const sourceLabel =
          fileList.length === 1 && firstFileName
            ? `${adapter.name} (${firstFileName})`
            : `${adapter.name} (${fileList.length} files)`;

        if (shouldBypassEmptyDropOrFolderPreview(opts, stats, allErrors)) {
          runtimeState.pendingFilePayloads = null;
          clearPendingPreviewCache();
          uiState.preview = null;
          runtimeState.selectedBookIds = new Set();
          uiState.statusText = `Everything in ${sourceLabel} is already synced (${
            stats.unchanged || 0
          } already in Logseq — nothing new to import).`;
          uiState.statusLevel = "success";
          await notify(`Reading Sync: ${uiState.statusText}`, "success", notifyOpts);
          return {
            ...stats,
            sourceType: "file",
            sourceLabel,
            adapterId,
            totalAdded: 0,
            totalUpdated: 0,
            skippedPreview: true
          };
        }

        const preview = panel.buildPreviewState(stats, {
          sourceType: "file",
          sourceLabel,
          adapterId,
          errors: allErrors
        });
        runtimeState.pendingFilePayloads =
          preview.totalAdded + preview.totalUpdated > 0
            ? {
                adapterId,
                adapterName: adapter.name,
                payloads: combinedPayloads,
                fileErrors: errors
              }
            : null;
        if (runtimeState.pendingFilePayloads && stats && stats.prefetchedState) {
          runtimeState.pendingPreviewCache = {
            prefetchedState: stats.prefetchedState,
            graphEpoch: myEpoch,
            settingsHash: computeSettingsHash(settings),
            sourceType: "file",
            adapterId
          };
        }
        uiState.preview = preview;
        uiState.statusText = `Preview ready — ${stats.added} new, ${stats.updated} updated across ${
          stats.booksProcessed
        } book${stats.booksProcessed === 1 ? "" : "s"}.`;
        uiState.statusLevel =
          allErrors.length > 0 || (stats.warnings && stats.warnings.length > 0)
            ? "warning"
            : "info";
        await notify(`Reading Sync: ${uiState.statusText}`, uiState.statusLevel, notifyOpts);
        return preview;
      }

      runtimeState.pendingFilePayloads = null;
      clearPendingPreviewCache();
      uiState.preview = null;
      runtimeState.selectedBookIds = new Set();
      if (stateStore.recordTombstones(stats.syncedEntryIds)) {
        stateStore.saveTombstones();
      }
      const manifest = stateStore.buildHistoryManifest(stats);
      stateStore.recordSyncHistory({
        source: adapter.name,
        added: stats.added,
        updated: stats.updated,
        unchanged: stats.unchanged,
        skippedLocalEdit: stats.skippedLocalEdit,
        skippedDeleted: stats.skippedDeleted,
        bookCount: stats.booksProcessed,
        ok: allErrors.length === 0,
        error: allErrors.length > 0 ? allErrors[0] : undefined,
        ...(manifest || {})
      });

      const timeStr = new Date().toLocaleTimeString();
      const summary = formatStats(`Imported ${adapter.name}`, stats);
      const bookTitlesHint = formatBookTitlesHint(stats.syncedBooks, 3);
      uiState.lastSyncedAt = timeStr;
      uiState.lastSummary = `${summary} · ${timeStr}`;
      uiState.statusText =
        allErrors.length > 0 ? "Import finished with warnings." : "Import complete.";
      uiState.statusLevel = allErrors.length > 0 ? "warning" : "success";
      if (allErrors.length === 0) {
        stateStore.setHasCompletedManualSync(true);
      }
      stateStore.recordSyncedBooks(stats.syncedBooks);
      stateStore.savePersistedState();
      stats.warnings = stateStore.mergeStorageWarnings(stats.warnings || []);
      uiState.warnings = stats.warnings;

      const toastMsg =
        stats.added > 0 && bookTitlesHint
          ? `Reading Sync — Imported ${stats.added} new note${
              stats.added === 1 ? "" : "s"
            } in ${bookTitlesHint}`
          : `Reading Sync — ${summary}`;
      await notify(toastMsg, allErrors.length > 0 ? "warning" : "success", notifyOpts);
      return stats;
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      uiState.statusText = "Import failed.";
      uiState.statusLevel = "error";
      uiState.lastSummary = msg;
      uiState.errors = [msg];
      await notify(`Reading Sync import failed: ${msg}`, "error", notifyOpts);
      throw err;
    } finally {
      runtimeState.syncInProgress = false;
      runtimeState.activeAbortController = null;
      uiState.busy = false;
      panel.renderPanel();
    }
  }

  async function importFileWithAdapter(adapterId, fileName, fileText, opts = {}) {
    const text = String(fileText == null ? "" : fileText);
    const pseudoFile = {
      name: fileName || "import.json",
      size: getUtf8ByteLength(text),
      async text() {
        return text;
      }
    };
    return importFilesWithAdapter(adapterId, [pseudoFile], opts);
  }

  return {
    readEntryFilesRecursive,
    extractFilesFromDataTransfer,
    handleFolderOrDropImport,
    autoDetectAndImportFiles,
    importFilesWithAdapter,
    importFileWithAdapter,
    commitFilePayloads
  };
}

export { createImportPipeline };
