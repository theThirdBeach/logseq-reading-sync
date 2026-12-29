import {
  STORAGE_KEY_PREFIX,
  TOMBSTONES_KEY_PREFIX,
  ACTIVE_TAB_STORAGE_KEY,
  MAX_TOMBSTONES,
  MAX_HISTORY_ENTRIES,
  MAX_MANIFEST_BOOKS,
  getSafeLocalStorage,
  normalizeBookId,
  safeLogWarn
} from "./constants.js";

function createStateStore({ uiState, getCurrentGraphName, onRender }) {
  let cursors = {};
  let syncHistory = [];
  let ignoredBooks = [];
  let tombstoneSyncIds = [];
  let tombstoneSet = new Set();
  let storageWarnings = [];
  let hasCompletedManualSync = false;

  function renderIfAvailable() {
    if (typeof onRender === "function") {
      onRender();
    }
  }

  function resolveGraphName(graphName) {
    if (graphName) return String(graphName);
    if (typeof getCurrentGraphName === "function") {
      return String(getCurrentGraphName() || "");
    }
    return "";
  }

  function getStorageKey(graphName) {
    const suffix = resolveGraphName(graphName).trim().toLowerCase() || "default";
    return `${STORAGE_KEY_PREFIX}${suffix}`;
  }

  function getTombstonesStorageKey(graphName) {
    const suffix = resolveGraphName(graphName).trim().toLowerCase() || "default";
    return `${TOMBSTONES_KEY_PREFIX}${suffix}`;
  }

  function addStorageWarning(msg) {
    const clean = String(msg || "").trim();
    if (!clean) return;
    if (!storageWarnings.includes(clean)) {
      storageWarnings.push(clean);
    }
    if (!Array.isArray(uiState.warnings)) {
      uiState.warnings = [];
    }
    if (!uiState.warnings.includes(clean)) {
      uiState.warnings.push(clean);
    }
  }

  function mergeStorageWarnings(warnings) {
    const out = [];
    if (Array.isArray(warnings)) {
      for (let i = 0; i < warnings.length; i++) {
        const w = String(warnings[i] || "").trim();
        if (w && !out.includes(w)) out.push(w);
      }
    }
    for (let i = 0; i < storageWarnings.length; i++) {
      const w = storageWarnings[i];
      if (w && !out.includes(w)) out.push(w);
    }
    return out;
  }

  function hasAnyCursor() {
    return Object.keys(cursors).some((k) => Boolean(cursors[k]));
  }

  function getCursor(adapterId) {
    return adapterId && cursors[adapterId] ? cursors[adapterId] : undefined;
  }

  function applyPendingCursors(pendingCursors) {
    if (!pendingCursors || typeof pendingCursors !== "object") return;
    const keys = Object.keys(pendingCursors);
    if (keys.length === 0) return;
    for (const key of keys) {
      cursors[key] = pendingCursors[key];
    }
    uiState.hasCursor = hasAnyCursor();
  }

  function getIgnoredBookIdSet() {
    return new Set(ignoredBooks.map((b) => normalizeBookId(b && b.id)).filter(Boolean));
  }

  function getTombstoneSetForSettings(settings) {
    if (!settings || settings.skipDeletedEntries !== true) return null;
    if (tombstoneSet.size === 0) return null;
    return tombstoneSet;
  }

  function loadTombstoneArray(rawList) {
    tombstoneSyncIds = [];
    tombstoneSet = new Set();
    if (!Array.isArray(rawList)) return;
    for (let i = 0; i < rawList.length; i++) {
      const id = String(rawList[i] == null ? "" : rawList[i]).trim();
      if (!id || tombstoneSet.has(id)) continue;
      tombstoneSet.add(id);
      tombstoneSyncIds.push(id);
    }
    if (tombstoneSyncIds.length > MAX_TOMBSTONES) {
      const overflow = tombstoneSyncIds.length - MAX_TOMBSTONES;
      const evicted = tombstoneSyncIds.splice(0, overflow);
      for (let i = 0; i < evicted.length; i++) {
        tombstoneSet.delete(evicted[i]);
      }
      addStorageWarning(
        `Deleted-note memory exceeded ${MAX_TOMBSTONES.toLocaleString()} entries; dropped ${evicted.length} oldest ${
          evicted.length === 1 ? "ID" : "IDs"
        }.`
      );
    }
  }

  function saveTombstones() {
    try {
      const ls = getSafeLocalStorage();
      if (!ls) return;
      ls.setItem(getTombstonesStorageKey(), JSON.stringify(tombstoneSyncIds));
    } catch (err) {
      safeLogWarn("[Reading Sync] Could not save deleted-note memory:", err);
      addStorageWarning(
        "Browser storage is full — deleted-note memory could not be saved. Free storage space or reset deleted-note memory in Reading Sync."
      );
    }
  }

  function recordTombstones(entryIds) {
    if (!Array.isArray(entryIds) || entryIds.length === 0) return false;
    let added = false;
    for (let i = 0; i < entryIds.length; i++) {
      const raw = entryIds[i];
      const id = String(raw == null ? "" : raw).trim();
      if (!id || tombstoneSet.has(id)) continue;
      tombstoneSet.add(id);
      tombstoneSyncIds.push(id);
      added = true;
    }
    if (tombstoneSyncIds.length > MAX_TOMBSTONES) {
      const overflow = tombstoneSyncIds.length - MAX_TOMBSTONES;
      const evicted = tombstoneSyncIds.splice(0, overflow);
      for (let i = 0; i < evicted.length; i++) {
        tombstoneSet.delete(evicted[i]);
      }
      const warnMsg = `Deleted-note memory reached ${MAX_TOMBSTONES.toLocaleString()} entries; dropped ${evicted.length} oldest ${
        evicted.length === 1 ? "ID" : "IDs"
      }. Older deleted notes could reappear on a full resync.`;
      safeLogWarn("[Reading Sync]", warnMsg);
      addStorageWarning(warnMsg);
    }
    uiState.tombstoneCount = tombstoneSet.size;
    return added;
  }

  function resetTombstones() {
    tombstoneSyncIds = [];
    tombstoneSet = new Set();
    uiState.tombstoneCount = 0;
    storageWarnings = storageWarnings.filter((w) => !/deleted-note memory/i.test(w));
    uiState.warnings = mergeStorageWarnings(
      (uiState.warnings || []).filter((w) => !/deleted-note memory/i.test(w))
    );
    saveTombstones();
    uiState.statusText =
      "Deleted-note memory cleared. Notes deleted in Logseq can be re-imported on the next sync.";
    uiState.statusLevel = "info";
    renderIfAvailable();
  }

  function buildHistoryManifest(stats) {
    const s = stats && typeof stats === "object" ? stats : {};
    const createdBlocks = Array.isArray(s.createdBlocks) ? s.createdBlocks : [];
    const totalFromStats = Number(s.createdBlocksTotal);
    const createdCount =
      Number.isFinite(totalFromStats) && totalFromStats > 0
        ? totalFromStats
        : createdBlocks.length;
    if (createdCount <= 0 && createdBlocks.length === 0) {
      return null;
    }
    const byBook = new Map();
    for (let i = 0; i < createdBlocks.length; i++) {
      const block = createdBlocks[i];
      if (!block || typeof block !== "object") continue;
      const label = String(block.bookTitle || block.pageName || "Untitled").trim();
      if (!label) continue;
      byBook.set(label, (byBook.get(label) || 0) + 1);
    }
    let bookCount = byBook.size;
    if (bookCount === 0 && Array.isArray(s.syncedBooks)) {
      bookCount = s.syncedBooks.filter((b) => (Number(b && b.added) || 0) > 0).length;
    }
    const manifestSummary =
      bookCount > 0
        ? `${createdCount} ${createdCount === 1 ? "block" : "blocks"} added across ${bookCount} ${
            bookCount === 1 ? "book" : "books"
          }`
        : `${createdCount} ${createdCount === 1 ? "block" : "blocks"} added`;
    const details = [];
    for (const [title, added] of byBook.entries()) {
      details.push({ title, added });
      if (details.length >= MAX_MANIFEST_BOOKS) break;
    }
    return { createdCount, manifestSummary, details };
  }

  function recordSyncHistory(entry) {
    if (!entry || typeof entry !== "object") return;
    const rec = {
      timestamp: entry.timestamp || new Date().toISOString(),
      source: String(entry.source || "Sync"),
      added: Number(entry.added) || 0,
      updated: Number(entry.updated) || 0,
      unchanged: Number(entry.unchanged) || 0,
      skippedLocalEdit: Number(entry.skippedLocalEdit) || 0,
      skippedDeleted: Number(entry.skippedDeleted) || 0,
      bookCount: Number(entry.bookCount) || 0,
      ok: Boolean(entry.ok)
    };
    if (entry.error) {
      rec.error = String(entry.error);
    }
    if (Number.isFinite(Number(entry.createdCount)) && Number(entry.createdCount) > 0) {
      rec.createdCount = Number(entry.createdCount);
    }
    if (typeof entry.manifestSummary === "string" && entry.manifestSummary.trim()) {
      rec.manifestSummary = entry.manifestSummary.trim();
    }
    if (Array.isArray(entry.details) && entry.details.length > 0) {
      rec.details = entry.details.slice(0, MAX_MANIFEST_BOOKS);
    }
    syncHistory.unshift(rec);
    if (syncHistory.length > MAX_HISTORY_ENTRIES) {
      syncHistory.length = MAX_HISTORY_ENTRIES;
    }
    uiState.syncHistory = syncHistory.slice();
  }

  function recordSyncedBooks(books) {
    if (!Array.isArray(books) || books.length === 0) return;
    const merged = [];
    const seen = new Set();
    const sorted = books.slice().sort((a, b) => {
      const scoreA = (Number(a.added) || 0) + (Number(a.updated) || 0);
      const scoreB = (Number(b.added) || 0) + (Number(b.updated) || 0);
      return scoreB - scoreA;
    });
    for (const item of [...sorted, ...uiState.recentBooks]) {
      const key = String((item && (item.pageName || item.title)) || "").toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push({
        title: item.title || item.pageName,
        pageName: item.pageName || item.title,
        added: Number(item.added) || 0,
        updated: Number(item.updated) || 0,
        unchanged: Number(item.unchanged) || 0,
        skippedLocalEdit: Number(item.skippedLocalEdit) || 0
      });
      if (merged.length >= 12) break;
    }
    uiState.recentBooks = merged;
  }

  function savePersistedState() {
    try {
      const ls = getSafeLocalStorage();
      if (!ls) return;
      ls.setItem(
        getStorageKey(),
        JSON.stringify({
          lastSyncedAt: uiState.lastSyncedAt || "",
          lastSummary: uiState.lastSummary || "",
          hasCompletedManualSync: Boolean(hasCompletedManualSync),
          lastSyncedBooks: Array.isArray(uiState.recentBooks)
            ? uiState.recentBooks.slice(0, 12)
            : [],
          ignoredBooks: ignoredBooks.slice(),
          adapterCursors: { ...cursors },
          syncHistory: syncHistory.slice(0, MAX_HISTORY_ENTRIES)
        })
      );
    } catch (err) {
      safeLogWarn("[Reading Sync] Could not save sync state:", err);
      addStorageWarning(
        "Browser storage is full — sync cursors and history could not be saved. Free storage space or reset deleted-note memory in Reading Sync."
      );
    }
  }

  function loadPersistedState(graphName) {
    try {
      const ls = getSafeLocalStorage();
      if (!ls) return;
      const tombRaw = ls.getItem(getTombstonesStorageKey(graphName));
      let hasDedicatedTombstones = false;
      if (tombRaw !== null && tombRaw !== undefined) {
        try {
          const parsedTomb = JSON.parse(tombRaw);
          if (Array.isArray(parsedTomb)) {
            loadTombstoneArray(parsedTomb);
            hasDedicatedTombstones = true;
          }
        } catch (err) {
          safeLogWarn("[Reading Sync] Could not parse stored tombstones:", err);
        }
      }

      const raw = ls.getItem(getStorageKey(graphName));
      let migratedLegacyTombstones = false;
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          if (typeof parsed.lastSyncedAt === "string") uiState.lastSyncedAt = parsed.lastSyncedAt;
          if (typeof parsed.lastSummary === "string") uiState.lastSummary = parsed.lastSummary;
          if (typeof parsed.hasCompletedManualSync === "boolean") {
            hasCompletedManualSync = parsed.hasCompletedManualSync;
          }
          if (Array.isArray(parsed.lastSyncedBooks)) {
            uiState.recentBooks = parsed.lastSyncedBooks.slice(0, 12);
          }
          if (Array.isArray(parsed.ignoredBooks)) {
            const seen = new Set();
            ignoredBooks = [];
            for (const item of parsed.ignoredBooks) {
              if (!item || typeof item !== "object") continue;
              const id = normalizeBookId(item.id);
              if (!id || seen.has(id)) continue;
              seen.add(id);
              ignoredBooks.push({ id, title: String(item.title || id).trim() });
            }
          }
          if (
            parsed.adapterCursors &&
            typeof parsed.adapterCursors === "object" &&
            !Array.isArray(parsed.adapterCursors)
          ) {
            cursors = {};
            for (const [k, v] of Object.entries(parsed.adapterCursors)) {
              if (typeof k === "string" && typeof v === "string" && v.trim()) {
                cursors[k] = v.trim();
              }
            }
          }
          if (!hasDedicatedTombstones && Array.isArray(parsed.tombstoneSyncIds)) {
            loadTombstoneArray(parsed.tombstoneSyncIds);
            migratedLegacyTombstones = true;
          }
          if (Array.isArray(parsed.syncHistory)) {
            syncHistory = parsed.syncHistory
              .filter((item) => item && typeof item === "object")
              .slice(0, MAX_HISTORY_ENTRIES);
          }
        }
      }

      uiState.ignoredBooks = ignoredBooks.slice();
      uiState.hasCursor = hasAnyCursor();
      uiState.tombstoneCount = tombstoneSet.size;
      uiState.syncHistory = syncHistory.slice();

      if (migratedLegacyTombstones) {
        saveTombstones();
        savePersistedState();
      }
    } catch (err) {
      safeLogWarn("[Reading Sync] Could not load persisted state:", err);
    }
  }

  function ignoreBook(id, title) {
    const cleanId = normalizeBookId(id);
    if (!cleanId) return;
    if (!ignoredBooks.some((b) => normalizeBookId(b && b.id) === cleanId)) {
      ignoredBooks.push({ id: cleanId, title: String(title || cleanId).trim() });
      uiState.ignoredBooks = ignoredBooks.slice();
      savePersistedState();
    }
  }

  function clearIgnoredBooks() {
    ignoredBooks = [];
    uiState.ignoredBooks = [];
    savePersistedState();
    uiState.statusText = "Cleared ignored books list.";
    uiState.statusLevel = "info";
    renderIfAvailable();
  }

  function loadPersistedActiveTab() {
    try {
      const ls = getSafeLocalStorage();
      if (!ls) return "";
      const raw = ls.getItem(ACTIVE_TAB_STORAGE_KEY);
      if (raw === "files" || raw === "server") return raw;
    } catch (_) {
      // Ignore storage errors
    }
    return "";
  }

  function persistActiveTab(tab) {
    try {
      const ls = getSafeLocalStorage();
      if (!ls) return;
      ls.setItem(ACTIVE_TAB_STORAGE_KEY, tab === "server" ? "server" : "files");
    } catch (_) {
      // Ignore storage errors
    }
  }

  function resetForGraphSwitch() {
    hasCompletedManualSync = false;
    ignoredBooks = [];
    cursors = {};
    tombstoneSyncIds = [];
    tombstoneSet = new Set();
    storageWarnings = [];
    syncHistory = [];
    uiState.preview = null;
    uiState.warnings = [];
    uiState.errors = [];
    uiState.recentBooks = [];
    uiState.lastSummary = "";
    uiState.lastSyncedAt = "";
    uiState.ignoredBooks = [];
    uiState.hasCursor = false;
    uiState.tombstoneCount = 0;
    uiState.syncHistory = [];
  }

  return {
    get cursors() {
      return cursors;
    },
    get syncHistory() {
      return syncHistory;
    },
    get ignoredBooks() {
      return ignoredBooks;
    },
    get tombstoneSyncIds() {
      return tombstoneSyncIds;
    },
    get tombstoneSet() {
      return tombstoneSet;
    },
    get storageWarnings() {
      return storageWarnings;
    },
    getHasCompletedManualSync: () => hasCompletedManualSync,
    setHasCompletedManualSync: (val) => {
      hasCompletedManualSync = Boolean(val);
    },
    getCursor,
    applyPendingCursors,
    hasAnyCursor,
    getIgnoredBookIdSet,
    getTombstoneSetForSettings,
    addStorageWarning,
    mergeStorageWarnings,
    loadPersistedState,
    savePersistedState,
    saveTombstones,
    loadTombstoneArray,
    recordTombstones,
    resetTombstones,
    recordSyncHistory,
    buildHistoryManifest,
    recordSyncedBooks,
    ignoreBook,
    clearIgnoredBooks,
    loadPersistedActiveTab,
    persistActiveTab,
    resetForGraphSwitch
  };
}

export { createStateStore };
