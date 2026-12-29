const UI_KEY = "logseq-reading-sync-panel";
const DEFAULT_UNCONFIGURED_STATUS =
  "Choose a highlight file or folder, or connect a library server.";
const SESSION_ONLY_TRUST_NOTE =
  "Session-only: nothing is saved to disk. You'll sign in again after restarting Logseq.";
const DEFAULT_PERSIST_TRUST_NOTE =
  "Your credentials are never written to Logseq Settings. Session tokens are stored locally in plain browser storage (localStorage) in Logseq's profile on this computer (outside your synced graph folder).";

const TRUSTED_HTML = Symbol("logseq-reading-sync.trustedHtml");

function escapeHtml(str) {
  return String(str == null ? "" : str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function trustedHtml(raw) {
  const value = String(raw == null ? "" : raw);
  return {
    [TRUSTED_HTML]: true,
    value,
    toString() {
      return value;
    }
  };
}

function renderHtmlValue(value) {
  if (value == null || value === false || value === true) {
    return "";
  }
  if (Array.isArray(value)) {
    let out = "";
    for (let i = 0; i < value.length; i += 1) {
      out += renderHtmlValue(value[i]);
    }
    return out;
  }
  if (typeof value === "object" && value[TRUSTED_HTML] === true) {
    return String(value.value);
  }
  return escapeHtml(value);
}

function html(strings, ...values) {
  let out = "";
  for (let i = 0; i < strings.length; i += 1) {
    out += strings[i];
    if (i < values.length) {
      out += renderHtmlValue(values[i]);
    }
  }
  return out;
}

function joinNaturalList(items) {
  if (!Array.isArray(items) || items.length === 0) return "";
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

function formatBookCountSummary(book) {
  const parts = [];
  const added = Number(book && book.added) || 0;
  const updated = Number(book && book.updated) || 0;
  const unchanged = Number(book && book.unchanged) || 0;
  const skipped = Number(book && book.skippedLocalEdit) || 0;

  if (added > 0) parts.push(`${added} new`);
  if (updated > 0) parts.push(`${updated} updated`);
  if (parts.length === 0 && skipped > 0) parts.push(`${skipped} local edits kept`);
  if (parts.length === 0 && unchanged > 0) parts.push("up to date");
  if (parts.length === 0) parts.push("0 new");
  return parts.join(", ");
}

function formatPreviewBookSummary(book) {
  const added = Number(book && book.added) || 0;
  const updated = Number(book && book.updated) || 0;
  const unchanged = Number(book && book.unchanged) || 0;
  const skipped = Number(book && book.skippedLocalEdit) || 0;
  const skippedDeleted = Number(book && book.skippedDeleted) || 0;
  const parts = [`${added} new`];
  if (updated > 0) parts.push(`${updated} updated`);
  parts.push(`${unchanged} already synced`);
  if (skipped > 0) parts.push(`${skipped} local edits kept`);
  if (skippedDeleted > 0) parts.push(`${skippedDeleted} deleted notes skipped`);
  return parts.join(", ");
}

function isPreviewBookSelected(book) {
  return Boolean(book) && book.selected !== false;
}

function computePreviewTotals(preview) {
  const books = preview && Array.isArray(preview.syncedBooks) ? preview.syncedBooks : [];
  let selectedCount = 0;
  let selectedActionableBooks = 0;
  let selectableCount = 0;
  let newPageCount = 0;
  let totalAdded = 0;
  let totalUpdated = 0;
  let totalUnchanged = 0;
  let totalSkipped = 0;
  let totalSkippedDeleted = 0;
  let anyBookHasChanges = false;
  let hasSelectableBooks = false;

  for (const book of books) {
    if (book && book.externalBookId) {
      hasSelectableBooks = true;
      selectableCount += 1;
    }
    const added = Number(book && book.added) || 0;
    const updated = Number(book && book.updated) || 0;
    const hasBookChanges = added + updated > 0;
    if (hasBookChanges) {
      anyBookHasChanges = true;
    }
    if (!isPreviewBookSelected(book)) {
      continue;
    }
    selectedCount += 1;
    if (hasBookChanges) {
      selectedActionableBooks += 1;
      if (book && book.pageExists === false) {
        newPageCount += 1;
      }
    }
    totalAdded += added;
    totalUpdated += updated;
    totalUnchanged += Number(book && book.unchanged) || 0;
    totalSkipped += Number(book && book.skippedLocalEdit) || 0;
    totalSkippedDeleted += Number(book && book.skippedDeleted) || 0;
  }

  return {
    books,
    selectedCount,
    selectedActionableBooks,
    selectableCount,
    hasSelectableBooks,
    newPageCount,
    totalAdded,
    totalUpdated,
    totalUnchanged,
    totalSkipped,
    totalSkippedDeleted,
    selectedAdded: totalAdded,
    selectedUpdated: totalUpdated,
    anyBookHasChanges,
    hasChanges: totalAdded + totalUpdated > 0
  };
}

function formatPreviewImpactSummary(previewOrTotals) {
  const isTotalsObject =
    previewOrTotals &&
    typeof previewOrTotals === "object" &&
    Array.isArray(previewOrTotals.books) &&
    typeof previewOrTotals.totalAdded === "number";
  const totals = isTotalsObject ? previewOrTotals : computePreviewTotals(previewOrTotals);
  const emptyHint =
    !isTotalsObject && previewOrTotals && previewOrTotals.emptyHint
      ? String(previewOrTotals.emptyHint)
      : "Nothing new will be added.";

  if (totals.books.length === 0) {
    return emptyHint;
  }

  const totalNotes = totals.totalAdded + totals.totalUpdated;
  const parenthetical = [];
  if (totals.totalSkipped > 0) {
    parenthetical.push(
      `${totals.totalSkipped} local edit${totals.totalSkipped === 1 ? " stays" : "s stay"} untouched`
    );
  }
  if (totals.totalSkippedDeleted > 0) {
    parenthetical.push(
      `${totals.totalSkippedDeleted} deleted note${totals.totalSkippedDeleted === 1 ? "" : "s"} skipped`
    );
  }
  const suffix = parenthetical.length > 0 ? ` (${parenthetical.join(", ")})` : "";

  if (totalNotes === 0) {
    if (totals.anyBookHasChanges) {
      return "Select at least one book with changes to preview what will be written.";
    }
    if (totals.totalSkipped > 0 || totals.totalSkippedDeleted > 0) {
      return `No new notes will be added${suffix}.`;
    }
    return emptyHint;
  }

  const clauses = [];
  if (totals.newPageCount > 0) {
    clauses.push(
      `create ${totals.newPageCount} new book page${totals.newPageCount === 1 ? "" : "s"}`
    );
  }
  if (totals.totalAdded > 0) {
    clauses.push(`add ${totals.totalAdded} note${totals.totalAdded === 1 ? "" : "s"}`);
  }
  if (totals.totalUpdated > 0) {
    clauses.push(`update ${totals.totalUpdated} note${totals.totalUpdated === 1 ? "" : "s"}`);
  }

  const selectionNote =
    totals.hasSelectableBooks && totals.selectedCount < totals.books.length
      ? ` · ${totals.selectedCount} of ${totals.books.length} books selected`
      : "";

  return `Will ${joinNaturalList(clauses)}${suffix}.${selectionNote}`;
}

function getSelectedFileAdapter(fileAdapters, selectedFileSource) {
  if (!selectedFileSource || selectedFileSource === "auto") return null;
  return fileAdapters.find((a) => a && a.id === selectedFileSource) || null;
}

function formatAutoImportGuide(fileAdapters) {
  const names = [];
  const seen = new Set();
  for (const adapter of fileAdapters) {
    const rawName = String((adapter && adapter.name) || "").trim();
    if (!rawName) continue;
    let label = rawName.replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s+/g, " ").trim();
    if (/^CSV\s*\/\s*Universal Export$/i.test(label)) {
      label = "CSV spreadsheets";
    }
    if (!label || seen.has(label)) continue;
    seen.add(label);
    names.push(label);
  }
  if (names.length === 0) return "";
  return `Auto-detects files from ${joinNaturalList(names)}. Pick files or a folder to preview.`;
}

function computeFileAccept(fileAdapters, selectedAdapter) {
  if (selectedAdapter) {
    return selectedAdapter.fileAccept || ".json,.csv";
  }
  const tokens = [];
  const seen = new Set();
  for (const adapter of fileAdapters) {
    const raw = String((adapter && adapter.fileAccept) || "");
    for (const part of raw.split(",")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      tokens.push(trimmed);
    }
  }
  return tokens.length > 0 ? tokens.join(",") : ".json,.csv";
}

function getIgnoredBookCount(state) {
  if (!state) return 0;
  if (Array.isArray(state.ignoredBooks) && state.ignoredBooks.length > 0) {
    return state.ignoredBooks.length;
  }
  const explicitCount = Number(state.ignoredBookCount) || 0;
  if (explicitCount > 0) return explicitCount;
  const previewCount = Number(state.preview && state.preview.ignoredBooksCount) || 0;
  return previewCount > 0 ? previewCount : 0;
}

function formatHistoryTimestamp(ts) {
  if (!ts) return "";
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return String(ts);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const mon = months[date.getMonth()];
  const day = date.getDate();
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${mon} ${day}, ${hh}:${mm}`;
}

function formatHistoryEntrySummary(entry) {
  if (!entry) return "";
  if (entry.ok === false || entry.error) {
    return entry.error ? `Error: ${entry.error}` : "Failed";
  }
  const parts = [];
  const bookCount = Number(entry.bookCount) || 0;
  const added = Number(entry.added) || 0;
  const updated = Number(entry.updated) || 0;
  const unchanged = Number(entry.unchanged) || 0;
  const skippedLocal = Number(entry.skippedLocalEdit) || 0;
  const skippedDeleted = Number(entry.skippedDeleted) || 0;

  if (bookCount > 0) parts.push(`${bookCount} ${bookCount === 1 ? "book" : "books"}`);
  if (added > 0) parts.push(`${added} new`);
  if (updated > 0) parts.push(`${updated} updated`);
  if (skippedLocal > 0) parts.push(`${skippedLocal} local edits kept`);
  if (skippedDeleted > 0) parts.push(`${skippedDeleted} deleted notes skipped`);
  if (added === 0 && updated === 0 && skippedLocal === 0 && skippedDeleted === 0) {
    parts.push(unchanged > 0 ? "up to date" : "0 changes");
  }
  return parts.join(", ");
}

function getRemoteAdaptersFromState(state) {
  if (state && Array.isArray(state.remoteAdapters)) {
    return state.remoteAdapters;
  }
  return [];
}

function getFileAdaptersFromState(state) {
  if (state && Array.isArray(state.fileAdapters)) {
    return state.fileAdapters;
  }
  return [];
}

function getPreferredRemoteAdapter(remoteAdapters) {
  return remoteAdapters.find((a) => a && a.quickSetup) || remoteAdapters[0] || null;
}

function resolveActiveTab(state, configuredRemotes) {
  if (state && (state.activeTab === "files" || state.activeTab === "server")) {
    return state.activeTab;
  }
  return configuredRemotes.length > 0 ? "server" : "files";
}

function renderTabs(activeTab, configuredRemotes, busy) {
  const isFiles = activeTab === "files";
  const isServer = activeTab === "server";
  const serverDot =
    configuredRemotes.length > 0
      ? `<span class="lrs-tab-dot" aria-hidden="true"></span>`
      : "";
  const disabledAttr = busy ? "disabled" : "";

  return `
    <div class="lrs-tabs" role="tablist" aria-label="Reading sync mode">
      <button
        type="button"
        class="lrs-tab${isFiles ? " lrs-tab-active" : ""}"
        id="lrs-tab-files"
        data-tab="files"
        role="tab"
        aria-selected="${isFiles ? "true" : "false"}"
        aria-controls="lrs-tabpanel-files"
        tabindex="${isFiles ? "0" : "-1"}"
        ${disabledAttr}
      >
        <span class="lrs-tab-label">Import Files</span>
        <span class="lrs-tab-sub">Offline · No login</span>
      </button>
      <button
        type="button"
        class="lrs-tab${isServer ? " lrs-tab-active" : ""}"
        id="lrs-tab-server"
        data-tab="server"
        role="tab"
        aria-selected="${isServer ? "true" : "false"}"
        aria-controls="lrs-tabpanel-server"
        tabindex="${isServer ? "0" : "-1"}"
        ${disabledAttr}
      >
        <span class="lrs-tab-label">Library Server${serverDot}</span>
        <span class="lrs-tab-sub">Auto-sync · Sign-in</span>
      </button>
    </div>
  `;
}

function renderFilesTabPanel(state, fileAdapters, activeTab, busy) {
  const isHidden = activeTab !== "files";
  const selectedFileSource =
    state && typeof state.selectedFileSource === "string" ? state.selectedFileSource : "auto";
  const selectedAdapter = getSelectedFileAdapter(fileAdapters, selectedFileSource);
  const activeValue = selectedAdapter ? selectedAdapter.id : "auto";
  const dropzoneActive = Boolean(state && state.dropzoneActive);

  const optionsHtml = [
    `<option value="auto"${activeValue === "auto" ? " selected" : ""}>Auto-detect (all supported readers)</option>`,
    ...fileAdapters.map(
      (adapter) =>
        `<option value="${escapeHtml(adapter.id)}"${
          activeValue === adapter.id ? " selected" : ""
        }>${escapeHtml(adapter.name)}</option>`
    )
  ].join("");

  const guideText = selectedAdapter
    ? selectedAdapter.exportGuide || selectedAdapter.shortDescription || ""
    : formatAutoImportGuide(fileAdapters);

  const controlsHtml =
    fileAdapters.length > 0
      ? `
        <div class="lrs-field">
          <label class="lrs-field-label" for="lrs-file-source-select">Choose your e-reader or app</label>
          <select class="lrs-input lrs-select" id="lrs-file-source-select" ${busy ? "disabled" : ""}>
            ${optionsHtml}
          </select>
        </div>
        <div class="lrs-file-actions">
          <button type="button" class="lrs-btn lrs-btn-primary" id="lrs-import-file-btn" ${busy ? "disabled" : ""}>Choose File(s) to Preview…</button>
          <button type="button" class="lrs-btn" id="lrs-import-folder-btn" ${busy ? "disabled" : ""}>Choose Folder…</button>
        </div>
        <div class="lrs-dropzone${dropzoneActive ? " lrs-dropzone-active" : ""}" id="lrs-dropzone">
          Or drop highlight files or a folder here
        </div>
        <div class="lrs-helper" id="lrs-import-guide">${escapeHtml(guideText)}</div>
      `
      : `<div class="lrs-helper">No file importers are currently enabled.</div>`;

  return `
    <div
      class="lrs-tabpanel"
      id="lrs-tabpanel-files"
      role="tabpanel"
      aria-labelledby="lrs-tab-files"
      ${isHidden ? "hidden" : ""}
    >
      <p class="lrs-tab-intro">Import highlights from files or folders on this computer. No server or login needed.</p>
      ${controlsHtml}
    </div>
  `;
}

function renderServerCard(adapter, busy) {
  const id = escapeHtml(adapter.id);
  const name = adapter.name || adapter.id || "Server";
  const isPaused = adapter.paused === true && !adapter.configured;
  const isExpired = !isPaused && adapter.sessionExpired === true;
  const dotClass =
    isExpired || isPaused
      ? "lrs-status-dot lrs-status-dot-warn"
      : "lrs-status-dot lrs-status-dot-ok";
  const authPillClass =
    isExpired || isPaused
      ? "lrs-server-auth-pill lrs-server-auth-pill-warn"
      : "lrs-server-auth-pill";

  const metaParts = [];
  if (adapter.connectionLabel) {
    metaParts.push(`<span class="lrs-server-card-meta">${escapeHtml(adapter.connectionLabel)}</span>`);
  }
  const authLabel = adapter.authStatusLabel || (isPaused ? "Paused" : "");
  if (authLabel) {
    metaParts.push(`<span class="${authPillClass}">${escapeHtml(authLabel)}</span>`);
  }

  const rawStability =
    typeof adapter.stability === "string" ? adapter.stability.trim().toLowerCase() : "";
  const tooltipParts = [];
  if (adapter.apiVersionTested) {
    tooltipParts.push(`API tested: ${String(adapter.apiVersionTested).trim()}`);
  }
  if (adapter.lastVerified) {
    tooltipParts.push(`Verified: ${String(adapter.lastVerified).trim()}`);
  }
  const tooltipAttr =
    tooltipParts.length > 0 ? html` title="${tooltipParts.join(" · ")}"` : "";
  const stabilityPillHtml =
    rawStability === "beta" || rawStability === "unofficial"
      ? html`<span class="lrs-stability-pill lrs-stability-pill-${rawStability}"${trustedHtml(
          tooltipAttr
        )}>${rawStability}</span>`
      : "";
  const nameTitleAttr = stabilityPillHtml ? "" : tooltipAttr;

  if (isPaused) {
    return `
      <div class="lrs-server-card lrs-server-card-paused" data-server-card-id="${id}">
        <div class="lrs-server-card-header">
          <div class="lrs-server-card-title-row">
            <span class="${dotClass}" aria-hidden="true"></span>
            <span class="lrs-server-card-name"${nameTitleAttr}>${escapeHtml(name)}</span>
            ${stabilityPillHtml}
          </div>
          ${metaParts.length > 0 ? `<div class="lrs-server-card-sub">${metaParts.join("")}</div>` : ""}
        </div>
        <button
          type="button"
          class="lrs-btn lrs-btn-primary"
          data-pause-adapter-id="${id}"
          ${busy ? "disabled" : ""}
        >${escapeHtml(`Resume ${name}`)}</button>
        <div class="lrs-server-card-actions">
          <button type="button" class="lrs-btn lrs-btn-subtle" data-setup-adapter-id="${id}" ${busy ? "disabled" : ""}>Update Login</button>
          <button type="button" class="lrs-btn lrs-btn-subtle" data-signout-adapter-id="${id}" ${busy ? "disabled" : ""}>Sign Out</button>
        </div>
      </div>
    `;
  }

  const expiredBanner = isExpired
    ? `
      <div class="lrs-server-expired" role="alert">
        <span>Session expired — sign in again to continue syncing.</span>
        <button
          type="button"
          class="lrs-btn lrs-btn-warn"
          data-setup-adapter-id="${id}"
          ${busy ? "disabled" : ""}
        >Sign In Again</button>
      </div>
    `
    : "";

  const pauseBtn = `
    <button
      type="button"
      class="lrs-btn lrs-btn-subtle lrs-server-resync-btn"
      data-pause-adapter-id="${id}"
      title="Temporarily pause syncing for this server without signing out."
      ${busy ? "disabled" : ""}
    >Pause</button>
  `;

  const fullResyncBtn =
    adapter.hasCursor === true
      ? `
        <button
          type="button"
          class="lrs-btn lrs-btn-subtle lrs-server-resync-btn"
          data-full-resync-id="${id}"
          title="Re-checks every book from the start — already synced notes won't duplicate."
          ${busy ? "disabled" : ""}
        >Full Resync</button>
      `
      : "";

  return `
    <div class="lrs-server-card" data-server-card-id="${id}">
      <div class="lrs-server-card-header">
        <div class="lrs-server-card-title-row">
          <span class="${dotClass}" aria-hidden="true"></span>
          <span class="lrs-server-card-name"${nameTitleAttr}>${escapeHtml(name)}</span>
          ${stabilityPillHtml}
        </div>
        ${metaParts.length > 0 ? `<div class="lrs-server-card-sub">${metaParts.join("")}</div>` : ""}
      </div>
      ${expiredBanner}
      <button
        type="button"
        class="lrs-btn lrs-btn-primary"
        data-remote-sync-id="${id}"
        ${busy ? "disabled" : ""}
      >${busy ? "Working…" : escapeHtml(`Sync ${name} Now`)}</button>
      <div class="lrs-server-card-actions">
        <button type="button" class="lrs-btn" data-remote-preview-id="${id}" ${busy ? "disabled" : ""}>Preview Changes</button>
        <button type="button" class="lrs-btn" data-remote-test-id="${id}" ${busy ? "disabled" : ""}>Test</button>
        <button type="button" class="lrs-btn lrs-btn-subtle" data-setup-adapter-id="${id}" ${busy ? "disabled" : ""}>Update Login</button>
        <button type="button" class="lrs-btn lrs-btn-subtle" data-signout-adapter-id="${id}" ${busy ? "disabled" : ""}>Sign Out</button>
      </div>
      <div class="lrs-server-card-extra">
        ${pauseBtn}
        ${fullResyncBtn}
      </div>
    </div>
  `;
}

function renderConnectServerCard(state, remoteAdapters, configuredRemotes, unconnectedRemotes, busy, showQuickSetup) {
  if (unconnectedRemotes.length === 0) return "";
  const preferredId = state && typeof state.selectedServerId === "string" ? state.selectedServerId : "";
  const selectedServer =
    unconnectedRemotes.find((a) => a && a.id === preferredId) ||
    unconnectedRemotes[0] ||
    remoteAdapters[0];
  if (!selectedServer) return "";

  const heading = configuredRemotes.length > 0 ? "Add another server" : "Connect a Library Server";
  const optionsHtml = unconnectedRemotes
    .map(
      (adapter) =>
        `<option value="${escapeHtml(adapter.id)}"${
          adapter.id === selectedServer.id ? " selected" : ""
        }>${escapeHtml(adapter.name || adapter.id)}</option>`
    )
    .join("");
  const description = selectedServer.shortDescription || "";
  const btnClass = configuredRemotes.length > 0 ? "lrs-btn" : "lrs-btn lrs-btn-primary";
  const btnLabel = `Connect ${selectedServer.name || "Server"}`;

  return `
    <div class="lrs-connect-card" id="lrs-connect-card">
      <div class="lrs-connect-card-title">${escapeHtml(heading)}</div>
      <div class="lrs-field">
        <label class="lrs-field-label" for="lrs-server-picker">Choose a library server</label>
        <select class="lrs-input lrs-select" id="lrs-server-picker" ${busy ? "disabled" : ""}>
          ${optionsHtml}
        </select>
      </div>
      <div class="lrs-helper" id="lrs-server-picker-desc">${escapeHtml(description)}</div>
      <button
        type="button"
        class="${btnClass}"
        id="lrs-open-setup-btn"
        data-setup-adapter-id="${escapeHtml(selectedServer.id)}"
        aria-expanded="${showQuickSetup ? "true" : "false"}"
        aria-controls="lrs-setup-drawer"
        ${busy ? "disabled" : ""}
      >${escapeHtml(btnLabel)}</button>
    </div>
  `;
}

function renderServerTabPanel(state, remoteAdapters, configuredRemotes, activeTab, busy, showQuickSetup) {
  const isHidden = activeTab !== "server";
  const pausedRemotes = remoteAdapters.filter((a) => a && !a.configured && a.paused);
  const activeOrPausedRemotes = [...configuredRemotes, ...pausedRemotes];
  const unconnectedRemotes = remoteAdapters.filter((a) => a && !a.configured && !a.paused);
  const autoSyncNotice = state && state.autoSyncNotice ? String(state.autoSyncNotice) : "";

  const noticeHtml = autoSyncNotice
    ? `<div class="lrs-autosync-pill">${escapeHtml(autoSyncNotice)}</div>`
    : "";
  const cardsHtml = activeOrPausedRemotes.map((adapter) => renderServerCard(adapter, busy)).join("");
  const connectHtml = renderConnectServerCard(
    state,
    remoteAdapters,
    activeOrPausedRemotes,
    unconnectedRemotes,
    busy,
    showQuickSetup
  );
  const emptyHtml =
    remoteAdapters.length === 0
      ? `<div class="lrs-helper">No library servers are available.</div>`
      : "";

  return `
    <div
      class="lrs-tabpanel"
      id="lrs-tabpanel-server"
      role="tabpanel"
      aria-labelledby="lrs-tab-server"
      ${isHidden ? "hidden" : ""}
    >
      ${noticeHtml}
      ${cardsHtml}
      ${connectHtml}
      ${emptyHtml}
    </div>
  `;
}

function getQuickSetupFields(state, qs, hasSavedSecret) {
  if (Array.isArray(qs.fields) && qs.fields.length > 0) {
    return qs.fields;
  }
  return [
    {
      id: "url",
      label: "Server URL",
      type: "text",
      inputMode: "url",
      placeholder: qs.urlPlaceholder || "https://books.example.com",
      autocomplete: "url"
    },
    {
      id: "username",
      label: "Username",
      type: "text",
      placeholder: qs.usernamePlaceholder || (state && state.quickSetupUsernamePlaceholder) || "Your web login",
      autocomplete: "username"
    },
    {
      id: "password",
      label: "Password",
      type: "password",
      secret: true,
      placeholder: hasSavedSecret
        ? "Leave blank to keep saved password"
        : qs.passwordPlaceholder || "Enter password",
      autocomplete: "current-password"
    }
  ];
}

function renderQuickSetupDrawer(state, remoteAdapters) {
  if (!state || !state.showQuickSetup) return "";
  const busy = Boolean(state.busy);
  const values = state.quickSetupValues || {};
  const hasSavedPassword = Boolean(state.hasSavedPassword);
  const hasSavedSession = Boolean(state.hasSavedSession);
  const hasSavedSecret = hasSavedPassword || hasSavedSession;
  const drawerError = state.quickSetupError || "";
  const preferred = getPreferredRemoteAdapter(remoteAdapters || []);
  const targetName = state.quickSetupTargetName || (preferred && preferred.name) || "Library Server";
  const qs = state && state.quickSetup && typeof state.quickSetup === "object" ? state.quickSetup : {};
  const drawerTitle = qs.title || `${targetName} Sign-In`;
  const fields = getQuickSetupFields(state, qs, hasSavedSecret);
  const keepSignedIn =
    state.quickSetupKeepSignedIn !== undefined
      ? Boolean(state.quickSetupKeepSignedIn)
      : state.keepSignedIn !== undefined
      ? Boolean(state.keepSignedIn)
      : qs.defaultKeepSignedIn !== false;
  const trustNote = keepSignedIn
    ? qs.trustNote || qs.note || DEFAULT_PERSIST_TRUST_NOTE
    : SESSION_ONLY_TRUST_NOTE;

  const fieldsHtml = fields
    .map((field) => {
      if (!field || !field.id) return "";
      const fieldId = String(field.id);
      const domId = `lrs-setup-field-${fieldId}`;
      const isSecret = Boolean(field.secret || field.type === "password");
      const inputType = isSecret ? "password" : "text";
      const useUrlInputMode = field.inputMode === "url" || field.type === "url" || fieldId === "url";
      const rawValue = isSecret
        ? ""
        : values[fieldId] != null
        ? String(values[fieldId])
        : "";
      const label = field.label || fieldId;
      const placeholder =
        isSecret && hasSavedSecret && !field.placeholder
          ? "Leave blank to keep saved login"
          : field.placeholder || "";
      const autocomplete = field.autocomplete || (isSecret ? "current-password" : "off");
      const helpHtml = field.helpText
        ? `<span class="lrs-field-help">${escapeHtml(field.helpText)}</span>`
        : "";

      return `
        <label class="lrs-field" for="${escapeHtml(domId)}">
          <span class="lrs-field-label">${escapeHtml(label)}</span>
          <input
            type="${inputType}"
            ${useUrlInputMode ? 'inputmode="url"' : ""}
            class="lrs-input"
            id="${escapeHtml(domId)}"
            data-setup-field="${escapeHtml(fieldId)}"
            placeholder="${escapeHtml(placeholder)}"
            autocomplete="${escapeHtml(autocomplete)}"
            value="${escapeHtml(rawValue)}"
            ${busy ? "disabled" : ""}
          />
          ${helpHtml}
        </label>
      `;
    })
    .join("");

  return `
    <div class="lrs-drawer" id="lrs-setup-drawer" aria-label="${escapeHtml(drawerTitle)}">
      <form id="lrs-setup-form" class="lrs-setup-form" novalidate>
        <div class="lrs-drawer-title">${escapeHtml(drawerTitle)}</div>
        ${fieldsHtml}
        <label class="lrs-checkbox-row" for="lrs-setup-keep-signed-in">
          <input
            type="checkbox"
            class="lrs-checkbox"
            id="lrs-setup-keep-signed-in"
            ${keepSignedIn ? "checked" : ""}
            ${busy ? "disabled" : ""}
          />
          <span>Keep me signed in on this computer</span>
        </label>
        <div class="lrs-drawer-note" id="lrs-setup-trust-note">${escapeHtml(trustNote)}</div>
        ${
          drawerError
            ? `<div class="lrs-drawer-error" id="lrs-setup-error" role="alert">${escapeHtml(drawerError)}</div>`
            : ""
        }
        <div class="lrs-drawer-actions">
          <button type="submit" class="lrs-btn lrs-btn-primary" id="lrs-setup-save-btn" ${busy ? "disabled" : ""}>
            ${busy ? "Testing…" : "Sign In &amp; Test"}
          </button>
          <button type="button" class="lrs-btn lrs-btn-subtle" id="lrs-setup-cancel-btn" ${busy ? "disabled" : ""}>
            Close
          </button>
        </div>
      </form>
    </div>
  `;
}

function renderSampleNotes(sampleNotes) {
  if (!Array.isArray(sampleNotes) || sampleNotes.length === 0) return "";
  const shown = sampleNotes.slice(0, 3);
  const cardsHtml = shown
    .map((sample) => {
      if (!sample) return "";
      const baseTitle = sample.bookTitle || sample.title || "";
      const bookTitle =
        sample.bookTitle && sample.pageName && sample.pageName !== sample.bookTitle
          ? `${sample.bookTitle} → ${sample.pageName}`
          : baseTitle || sample.pageName || "";
      const parentText = sample.parentText || "";
      const childText = sample.childText || "";
      let pillHtml = "";
      if (
        sample.isNewBook === true ||
        sample.isNewPage === true ||
        sample.status === "new page"
      ) {
        pillHtml = `<span class="lrs-pill lrs-pill-new">new page</span>`;
      } else if (
        sample.isUpdate === true ||
        sample.isUpdated === true ||
        sample.status === "updated"
      ) {
        pillHtml = `<span class="lrs-pill lrs-pill-muted">updated</span>`;
      }
      return `
        <div class="lrs-sample-card">
          ${
            bookTitle || pillHtml
              ? `<div class="lrs-sample-header"><span class="lrs-sample-book">${escapeHtml(
                  bookTitle
                )}</span>${pillHtml}</div>`
              : ""
          }
          ${parentText ? `<div class="lrs-sample-parent">${escapeHtml(parentText)}</div>` : ""}
          ${childText ? `<div class="lrs-sample-child">${escapeHtml(childText)}</div>` : ""}
        </div>
      `;
    })
    .join("");

  if (!cardsHtml) return "";
  return `
    <div class="lrs-preview-samples" id="lrs-preview-samples">
      <div class="lrs-preview-samples-label">Sample formatted notes</div>
      ${cardsHtml}
    </div>
  `;
}

function renderPreviewSchema(report) {
  if (!report || typeof report !== "object") return "";
  const missingProps = Array.isArray(report.missingProperties) ? report.missingProperties : [];
  const matchedProps = Array.isArray(report.matchedProperties) ? report.matchedProperties : [];
  const willCreateColorTags = Array.isArray(report.willCreateColorTags)
    ? report.willCreateColorTags.filter(Boolean)
    : [];
  const missingColorTags = Array.isArray(report.missingColorTags)
    ? report.missingColorTags.filter(Boolean)
    : [];
  const templateCollision =
    report.templateTagCollision && typeof report.templateTagCollision === "object"
      ? report.templateTagCollision
      : null;

  if (!report.isDbGraph) {
    return `<div class="lrs-badges"><span class="lrs-badge lrs-badge-ok">Markdown graph</span></div>`;
  }

  const badges = [];
  const summaryTokens = [];
  const hasBookTagWarning = Boolean(report.bookTag && !report.matchedBookTag);
  let hasSkippedOptionalProps = false;
  let hasMissingColorTags = false;
  let hasExpandedNotice = false;

  if (report.bookTag) {
    const cls = report.matchedBookTag ? "lrs-badge-ok" : "lrs-badge-warn";
    const label = report.matchedBookTag
      ? `#${report.bookTag} matched`
      : `#${report.bookTag} will be created`;
    badges.push(`<span class="lrs-badge ${cls}">${escapeHtml(label)}</span>`);
    if (report.matchedBookTag) summaryTokens.push(`#${report.bookTag}`);
  }
  if (matchedProps.length > 0) {
    badges.push(
      `<span class="lrs-badge lrs-badge-ok">Matched: ${escapeHtml(matchedProps.join(", "))}</span>`
    );
    summaryTokens.push(`${matchedProps.length} prop${matchedProps.length === 1 ? "" : "s"}`);
  }
  if (report.quoteTagMatched) {
    const quoteTagName = String(report.quoteTagName || "Quote").replace(/^#+/, "") || "Quote";
    badges.push(`<span class="lrs-badge lrs-badge-ok">#${escapeHtml(quoteTagName)}</span>`);
    summaryTokens.push(`#${quoteTagName}`);
  }
  if (report.locationMatched) {
    const locationPropertyName = report.locationPropertyName || "Location";
    badges.push(`<span class="lrs-badge lrs-badge-ok">${escapeHtml(locationPropertyName)}</span>`);
    summaryTokens.push(locationPropertyName);
  }
  if (report.sourceMatched) {
    const sourcePropertyName = report.sourcePropertyName || "Source";
    badges.push(`<span class="lrs-badge lrs-badge-ok">${escapeHtml(sourcePropertyName)}</span>`);
    summaryTokens.push(sourcePropertyName);
  }
  if (willCreateColorTags.length > 0) {
    hasExpandedNotice = true;
    const formatted = willCreateColorTags
      .map((t) => `#${String(t).replace(/^#+/, "")}`)
      .join(", ");
    badges.push(
      `<span class="lrs-badge lrs-badge-ok">Color tags to create: ${escapeHtml(formatted)}</span>`
    );
  } else if (missingColorTags.length > 0) {
    hasSkippedOptionalProps = true;
    hasMissingColorTags = true;
    const formatted = missingColorTags
      .map((t) => `#${String(t).replace(/^#+/, "")}`)
      .join(", ");
    badges.push(
      `<span class="lrs-badge lrs-badge-warn">Missing color tags (skipped): ${escapeHtml(
        formatted
      )}</span>`
    );
  }
  if (templateCollision) {
    hasExpandedNotice = true;
    const seg = String(templateCollision.parentSegment || report.bookTag || "Book");
    const suggested = String(templateCollision.suggestedTemplate || "{{title}} (Book)");
    badges.push(
      `<span class="lrs-badge lrs-badge-warn">Template namespace "${escapeHtml(
        seg
      )}/" conflicts with #${escapeHtml(seg)} tag (will use "${escapeHtml(suggested)}")</span>`
    );
  }
  if (missingProps.length > 0) {
    hasSkippedOptionalProps = true;
    badges.push(
      `<span class="lrs-badge lrs-badge-warn">Extra book details skipped (not in your graph yet): ${escapeHtml(
        missingProps.join(", ")
      )}</span>`
    );
  }

  if (badges.length === 0) return "";

  if (!hasSkippedOptionalProps && !hasBookTagWarning && !hasExpandedNotice) {
    const summaryText = summaryTokens.length > 0 ? summaryTokens.join(", ") : `${badges.length} matched`;
    return `
      <details class="lrs-schema-details">
        <summary>Book &amp; quote tags ready (${escapeHtml(summaryText)})</summary>
        <div class="lrs-badges">${badges.join("")}</div>
      </details>
    `;
  }

  let helperHtml = "";
  if (missingProps.length > 0 && hasMissingColorTags) {
    helperHtml = `<div class="lrs-helper">To create these automatically, turn on 'Create missing metadata properties' and 'Create missing highlight color tags' under Settings → Logseq Property Mapping.</div>`;
  } else if (hasMissingColorTags) {
    helperHtml = `<div class="lrs-helper">To create these automatically, turn on 'Create missing highlight color tags' under Settings → Logseq Property Mapping.</div>`;
  } else if (hasSkippedOptionalProps) {
    helperHtml = `<div class="lrs-helper">To fill these automatically, turn on 'Create missing metadata properties' under Settings → Logseq Property Mapping.</div>`;
  }

  return `
    <div class="lrs-badges">${badges.join("")}</div>
    ${helperHtml}
  `;
}

function renderPreviewCard(preview, state, busy) {
  if (!preview) return "";
  const totals = computePreviewTotals(preview);
  const books = totals.books;
  const isFilePreview = preview.sourceType === "file";
  const sourceLabel =
    preview.sourceLabel ||
    preview.adapterName ||
    (isFilePreview ? "File import" : "Library server");
  const graphName = preview.graphName || (state && state.graphName) || "";
  const contextParts = [`Source: ${sourceLabel}`];
  if (graphName) {
    contextParts.push(`Graph: ${graphName}`);
  }

  const impactText = formatPreviewImpactSummary(preview);
  const schemaHtml = renderPreviewSchema(preview.schemaReport);
  const samplesHtml = renderSampleNotes(preview.sampleNotes);

  const selectAllHtml =
    books.length > 1 && totals.hasSelectableBooks
      ? `
        <label class="lrs-checkbox-row lrs-preview-select-all-row" for="lrs-preview-select-all">
          <input
            type="checkbox"
            class="lrs-checkbox"
            id="lrs-preview-select-all"
            ${totals.selectedCount === totals.selectableCount ? "checked" : ""}
            ${busy ? "disabled" : ""}
          />
          <span>Select all (${totals.selectedCount} of ${totals.selectableCount})</span>
        </label>
      `
      : "";

  const previewFilterQuery =
    state && typeof state.previewFilterQuery === "string"
      ? state.previewFilterQuery
      : "";
  const normalizedFilter = previewFilterQuery.trim().toLowerCase();

  const filterInputHtml =
    books.length > 3
      ? html`<input type="search" id="lrs-preview-filter" class="lrs-input lrs-preview-filter" placeholder="Filter books…" aria-label="Filter preview books" value="${previewFilterQuery}" />`
      : "";

  const bookRows =
    books.length > 0
      ? `<ul class="lrs-preview-list">${books
          .map((book) => {
            const title = book.title || book.pageName || "Untitled";
            const showTargetPage =
              book.disambiguated === true &&
              Boolean(book.title) &&
              Boolean(book.pageName) &&
              book.pageName !== book.title;
            const displayTitle = showTargetPage ? `${title} → ${book.pageName}` : title;
            const titleLower = String(title).toLowerCase();
            const isHiddenByFilter = Boolean(normalizedFilter && !titleLower.includes(normalizedFilter));
            const hiddenAttr = isHiddenByFilter ? ' hidden style="display:none"' : "";
            const titleFilterAttr = html` data-book-title="${titleLower}"`;
            const pills = [];
            if (book.pageExists === false) {
              pills.push(`<span class="lrs-pill lrs-pill-new">new page</span>`);
            }
            if (book.disambiguated === true) {
              pills.push(`<span class="lrs-pill lrs-pill-warn">renamed to avoid conflict</span>`);
            }
            if (book.pageCollision === "concept-page") {
              pills.push(`<span class="lrs-pill lrs-pill-warn">matches existing page</span>`);
            }
            const pillsHtml = pills.length > 0 ? ` ${pills.join(" ")}` : "";
            const summaryHtml = `<span class="lrs-preview-counts">${escapeHtml(
              formatPreviewBookSummary(book)
            )}</span>`;
            if (book.externalBookId) {
              const extId = escapeHtml(book.externalBookId);
              const checkedAttr = book.selected === false ? "" : "checked";
              const disabledAttr = busy ? "disabled" : "";
              return `<li class="lrs-preview-item"${titleFilterAttr}${hiddenAttr}><div class="lrs-preview-row-top"><input type="checkbox" class="lrs-preview-checkbox" data-preview-book-id="${extId}" ${checkedAttr} ${disabledAttr} aria-label="Include ${escapeHtml(
                title
              )}" /><span class="lrs-preview-book">${escapeHtml(
                displayTitle
              )}${pillsHtml}</span><button type="button" class="lrs-preview-ignore-btn" data-ignore-book-id="${extId}" data-ignore-book-title="${escapeHtml(
                title
              )}" ${disabledAttr}>Ignore</button></div>${summaryHtml}</li>`;
            }
            return `<li class="lrs-preview-item"${titleFilterAttr}${hiddenAttr}><span class="lrs-preview-book">${escapeHtml(
              displayTitle
            )}${pillsHtml}</span>${summaryHtml}</li>`;
          })
          .join("")}</ul>`
      : "";

  const actionableNoteCount = totals.totalAdded + totals.totalUpdated;
  const actionableBookCount = totals.selectedActionableBooks;
  const verb = isFilePreview ? "Import" : "Sync";
  const busyConfirmLabel = isFilePreview ? "Importing…" : "Syncing…";
  const confirmText = `${verb} ${actionableNoteCount} Note${actionableNoteCount === 1 ? "" : "s"} (${actionableBookCount} Book${actionableBookCount === 1 ? "" : "s"})`;

  const primaryBtn =
    actionableNoteCount > 0
      ? `<button type="button" class="lrs-btn lrs-btn-primary" id="lrs-confirm-sync-btn" ${busy ? "disabled" : ""}>${
          busy ? escapeHtml(busyConfirmLabel) : escapeHtml(confirmText)
        }</button>`
      : "";
  const emptyNoticeHtml =
    actionableNoteCount === 0
      ? `<div class="lrs-preview-empty" id="lrs-preview-empty">Nothing new to import — everything selected is already up to date in Logseq.</div>`
      : "";
  const dismissBtnHtml =
    actionableNoteCount > 0
      ? `<button type="button" class="lrs-btn" id="lrs-preview-dismiss-btn" aria-label="Discard preview" ${busy ? "disabled" : ""}>Discard Preview</button>`
      : `<button type="button" class="lrs-btn lrs-btn-primary" id="lrs-preview-dismiss-btn" aria-label="Discard preview" ${busy ? "disabled" : ""}>Done</button>`;

  return `
    <div class="lrs-preview" id="lrs-preview-card">
      <div class="lrs-preview-banner">Preview Only — Nothing has been written to Logseq yet</div>
      <div class="lrs-preview-context">${escapeHtml(contextParts.join(" · "))}</div>
      <div class="lrs-preview-totals">${escapeHtml(impactText)}</div>
      ${emptyNoticeHtml}
      ${schemaHtml}
      ${samplesHtml}
      ${selectAllHtml}
      ${filterInputHtml}
      ${bookRows}
      <div class="lrs-preview-footer">
        ${dismissBtnHtml}
        ${primaryBtn}
      </div>
    </div>
  `;
}

function renderWarnings(warnings) {
  if (!Array.isArray(warnings) || warnings.length === 0) return "";
  if (warnings.length > 2) {
    return `
      <details class="lrs-warnings" id="lrs-warnings">
        <summary>${warnings.length} notices — click to view details</summary>
        <ul class="lrs-warning-list">
          ${warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}
        </ul>
      </details>
    `;
  }
  return `
    <div class="lrs-warnings" id="lrs-warnings">
      ${warnings.map((w) => `<div class="lrs-warning-item">${escapeHtml(w)}</div>`).join("")}
    </div>
  `;
}

function renderErrors(errors) {
  if (!Array.isArray(errors) || errors.length === 0) return "";
  if (errors.length === 1) {
    return `<div class="lrs-error-single" id="lrs-errors" role="alert">${escapeHtml(errors[0])}</div>`;
  }
  return `
    <details class="lrs-errors" id="lrs-errors" role="alert">
      <summary>${errors.length} errors — click to view details</summary>
      <ul class="lrs-error-list">
        ${errors.map((err) => `<li>${escapeHtml(err)}</li>`).join("")}
      </ul>
    </details>
  `;
}

function renderRecentBooks(recentBooks) {
  if (!Array.isArray(recentBooks) || recentBooks.length === 0) return "";
  const shown = recentBooks.slice(0, 8);
  const items = shown
    .map((book) => {
      const pageName = book.pageName || book.title || "";
      const title = book.title || pageName || "Untitled";
      const countText = formatBookCountSummary(book);
      return `
        <button
          type="button"
          class="lrs-book-item"
          data-page-name="${escapeHtml(pageName)}"
          title="Open ${escapeHtml(pageName)}"
        >
          <span class="lrs-book-title">${escapeHtml(title)}</span>
          <span class="lrs-book-meta">${escapeHtml(countText)} →</span>
        </button>
      `;
    })
    .join("");

  const overflowNote =
    recentBooks.length > 8
      ? `<div class="lrs-helper">Showing 8 of ${recentBooks.length}</div>`
      : "";

  return `
    <div class="lrs-section" id="lrs-recent-books">
      <div class="lrs-section-label">Recently Synced Books</div>
      <div class="lrs-book-list">${items}</div>
      ${overflowNote}
    </div>
  `;
}

function renderIgnoredBooks(state, busy) {
  const count = getIgnoredBookCount(state);
  if (count <= 0) return "";
  const label = `${count} ignored ${count === 1 ? "book" : "books"}`;
  return `
    <div class="lrs-ignored-row" id="lrs-ignored-books">
      <span>${escapeHtml(label)}</span>
      <button type="button" class="lrs-link-btn" id="lrs-clear-ignored-btn" ${busy ? "disabled" : ""}>Clear ignored</button>
    </div>
  `;
}

function renderHistoryManifest(entry) {
  if (!entry || typeof entry !== "object") return "";
  const parts = [];
  const hasManifestSummary =
    typeof entry.manifestSummary === "string" && entry.manifestSummary.trim();
  const hasCreatedCount =
    entry.createdCount != null &&
    entry.createdCount !== "" &&
    Number.isFinite(Number(entry.createdCount)) &&
    Number(entry.createdCount) >= 0;
  if (hasManifestSummary) {
    parts.push(
      html`<div class="lrs-history-manifest-summary">${entry.manifestSummary}</div>`
    );
  } else if (hasCreatedCount) {
    const count = Number(entry.createdCount);
    parts.push(
      html`<div class="lrs-history-manifest-summary">${`${count} ${
        count === 1 ? "block" : "blocks"
      } added`}</div>`
    );
  }
  if (typeof entry.details === "string" && entry.details.trim()) {
    parts.push(html`<div class="lrs-history-manifest-text">${entry.details}</div>`);
  } else if (Array.isArray(entry.details) && entry.details.length > 0) {
    const detailItems = entry.details
      .map((item) => {
        if (item == null) return "";
        if (typeof item === "string") return html`<li>${item}</li>`;
        if (typeof item === "object") {
          const label = item.title || item.pageName || item.label || "";
          const added = Number(item.added);
          const text =
            label && Number.isFinite(added) && added > 0
              ? `${label} (${added} added)`
              : String(label || "");
          return text ? html`<li>${text}</li>` : "";
        }
        return html`<li>${String(item)}</li>`;
      })
      .filter(Boolean);
    if (detailItems.length > 0) {
      parts.push(
        html`<ul class="lrs-history-manifest-list">${trustedHtml(detailItems.join(""))}</ul>`
      );
    }
  }
  if (parts.length === 0) return "";
  return html`<details class="lrs-history-manifest"><summary>Sync details</summary>${trustedHtml(
    parts.join("")
  )}</details>`;
}

function renderSyncHistory(history) {
  if (!Array.isArray(history) || history.length === 0) return "";
  const items = history
    .map((entry) => {
      const isError = Boolean(entry && (entry.ok === false || entry.error));
      const timeLabel = formatHistoryTimestamp(entry && entry.timestamp);
      const sourceLabel = (entry && entry.source) || "Sync";
      const metaText = formatHistoryEntrySummary(entry);
      const itemClass = isError ? "lrs-history-item lrs-history-item-error" : "lrs-history-item";
      const headerParts = [];
      if (timeLabel) headerParts.push(timeLabel);
      headerParts.push(sourceLabel);
      const manifestHtml = renderHistoryManifest(entry);
      return `<li class="${itemClass}"><span class="lrs-history-item-title">${escapeHtml(
        headerParts.join(" · ")
      )}</span><span class="lrs-history-item-meta">${escapeHtml(metaText)}</span>${manifestHtml}</li>`;
    })
    .join("");

  return `
    <details class="lrs-history" id="lrs-sync-history">
      <summary>Recent Sync Activity (${history.length})</summary>
      <ul class="lrs-history-list">${items}</ul>
    </details>
  `;
}

function renderHiddenFileInputs(fileAdapters, selectedFileSource) {
  if (fileAdapters.length === 0) return "";
  const selectedAdapter = getSelectedFileAdapter(fileAdapters, selectedFileSource);
  const accept = computeFileAccept(fileAdapters, selectedAdapter);
  return `
    <input type="file" class="lrs-file-input" id="lrs-file-input-unified" accept="${escapeHtml(
      accept
    )}" multiple hidden />
    <input type="file" class="lrs-file-input" id="lrs-folder-input-unified" webkitdirectory multiple hidden />
  `;
}

function renderPanelHtml(state) {
  const s = state || {};
  const busy = Boolean(s.busy);
  const showQuickSetup = Boolean(s.showQuickSetup);
  const remoteAdapters = getRemoteAdaptersFromState(s);
  const configuredRemotes = remoteAdapters.filter((a) => a && a.configured);
  const fileAdapters = getFileAdaptersFromState(s);
  const selectedFileSource = typeof s.selectedFileSource === "string" ? s.selectedFileSource : "auto";
  const hasNoConfiguredRemotes = configuredRemotes.length === 0;
  const hasPreview = Boolean(s.preview);
  const activeTab = resolveActiveTab(s, configuredRemotes);

  const rawStatusText = s.statusText;
  const statusText =
    hasNoConfiguredRemotes && (!rawStatusText || rawStatusText === "Ready to sync.")
      ? DEFAULT_UNCONFIGURED_STATUS
      : rawStatusText || "Ready to sync.";

  const statusLevel =
    s.statusLevel === "success" || s.statusLevel === "warning" || s.statusLevel === "error"
      ? s.statusLevel
      : "info";
  const lastSummary = s.lastSummary || "";
  const warnings = Array.isArray(s.warnings) ? s.warnings : [];
  const errors = Array.isArray(s.errors) ? s.errors : [];
  const recentBooks = Array.isArray(s.recentBooks) ? s.recentBooks : [];
  const syncHistory = Array.isArray(s.syncHistory) ? s.syncHistory : [];

  const showResetTombstonesBtn = s.skipDeletedEntries === true;
  const spinnerHtml = busy ? `<span class="lrs-spinner" aria-hidden="true"></span>` : "";
  const cancelBtn =
    busy && !hasPreview
      ? `<button type="button" class="lrs-btn lrs-btn-cancel" id="lrs-cancel-btn">Cancel</button>`
      : "";

  const resetTombstonesBtn = showResetTombstonesBtn
    ? `<button type="button" class="lrs-btn lrs-btn-subtle" id="lrs-reset-tombstones-btn" title="Clears deleted-note memory so notes you deleted in Logseq can be re-imported on the next sync." ${
        busy ? "disabled" : ""
      }>Forget deleted notes</button>`
    : "";

  const mainControlsHtml = hasPreview
    ? renderPreviewCard(s.preview, s, busy)
    : `
        ${renderTabs(activeTab, configuredRemotes, busy)}
        ${renderQuickSetupDrawer(s, remoteAdapters)}
        ${renderFilesTabPanel(s, fileAdapters, activeTab, busy)}
        ${renderServerTabPanel(s, remoteAdapters, configuredRemotes, activeTab, busy, showQuickSetup)}
        ${cancelBtn}
      `;

  return `
    <div class="lrs-backdrop" id="lrs-backdrop"></div>
    <div class="lrs-panel" id="lrs-panel" role="dialog" aria-modal="true" aria-labelledby="lrs-title">
      <div class="lrs-header">
        <h2 class="lrs-title" id="lrs-title">Reading Sync</h2>
        <button type="button" class="lrs-close" id="lrs-close-btn" title="Close" aria-label="Close">✕</button>
      </div>

      <div class="lrs-body">
        ${mainControlsHtml}

        <div class="lrs-status" id="lrs-status" data-level="${escapeHtml(statusLevel)}" role="status">
          ${spinnerHtml}<span id="lrs-status-text">${escapeHtml(statusText)}</span>
        </div>
        <div class="lrs-summary" id="lrs-summary" ${lastSummary ? "" : 'style="display:none"'}>
          ${escapeHtml(lastSummary)}
        </div>

        ${renderWarnings(warnings)}
        ${renderErrors(errors)}
        ${renderIgnoredBooks(s, busy)}
        ${renderRecentBooks(recentBooks)}
        ${renderSyncHistory(syncHistory)}

        <div class="lrs-footer">
          ${resetTombstonesBtn}
          <button type="button" class="lrs-btn lrs-btn-subtle" id="lrs-settings-btn">
            Settings
          </button>
        </div>
      </div>

      ${renderHiddenFileInputs(fileAdapters, selectedFileSource)}
    </div>
  `;
}

/**
 * Styles injected into the host Logseq document (toolbar button only).
 */
function getHostStyles() {
  return `
    .lrs-toolbar-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      border-radius: 6px;
      color: var(--ls-primary-text-color);
      opacity: 0.85;
      cursor: pointer;
    }
    .lrs-toolbar-btn:hover {
      opacity: 1;
      background: var(--ls-tertiary-background-color, rgba(128, 128, 128, 0.15));
    }
  `;
}

/**
 * Styles injected inside the plugin Main UI iframe.
 */
function getIframeStyles() {
  return `
    html {
      color-scheme: dark;
    }
    html[data-theme="light"] {
      color-scheme: light;
    }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background: transparent;
      overflow: hidden;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    .lrs-sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }
    .lrs-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.12);
    }
    .lrs-panel {
      --lrs-bg: #1c222d;
      --lrs-surface: #252d3b;
      --lrs-surface-hover: #2f394a;
      --lrs-fg: #e5e7eb;
      --lrs-fg-muted: #b0b8c5;
      --lrs-border: #374151;
      --lrs-btn-bg: #2a3344;
      --lrs-btn-hover-bg: #354055;
      --lrs-btn-primary-hover-bg: #1d4ed8;
      --lrs-btn-border: #4b5563;
      --lrs-input-bg: #141922;
      --lrs-tab-track: #141922;
      --lrs-tab-active-bg: #2a3344;
      --lrs-dot-ok: #22c55e;
      --lrs-dot-warn: #f59e0b;
      --lrs-dropzone-bg: rgba(59, 130, 246, 0.05);
      --lrs-dropzone-active-bg: rgba(59, 130, 246, 0.16);
      --lrs-dropzone-active-border: #60a5fa;
      --lrs-sample-bg: rgba(128, 128, 128, 0.09);
      --lrs-shadow: 0 14px 36px rgba(0, 0, 0, 0.42);
      --lrs-info-bg: rgba(59, 130, 246, 0.14);
      --lrs-info-border: rgba(96, 165, 250, 0.45);
      --lrs-info-fg: #bfdbfe;
      --lrs-success-bg: rgba(34, 197, 94, 0.14);
      --lrs-success-border: rgba(74, 222, 128, 0.45);
      --lrs-success-fg: #bbf7d0;
      --lrs-warning-bg: rgba(245, 158, 11, 0.16);
      --lrs-warning-border: rgba(251, 191, 36, 0.5);
      --lrs-warning-fg: #fde68a;
      --lrs-error-bg: rgba(239, 68, 68, 0.16);
      --lrs-error-border: rgba(248, 113, 113, 0.5);
      --lrs-error-fg: #fecaca;

      position: fixed;
      top: 52px;
      right: 18px;
      width: 380px;
      max-width: calc(100vw - 32px);
      max-height: calc(100vh - 72px);
      display: flex;
      flex-direction: column;
      box-sizing: border-box;
      padding: 14px;
      border-radius: 10px;
      background: var(--lrs-bg);
      color: var(--lrs-fg);
      border: 1px solid var(--lrs-border);
      box-shadow: var(--lrs-shadow);
      font-size: 13px;
      line-height: 1.45;
      z-index: 2;
    }
    html[data-theme="light"] .lrs-panel {
      --lrs-bg: #ffffff;
      --lrs-surface: #f8fafc;
      --lrs-surface-hover: #eef2f6;
      --lrs-fg: #1f2937;
      --lrs-fg-muted: #4b5563;
      --lrs-border: #d1d5db;
      --lrs-btn-bg: #f3f4f6;
      --lrs-btn-hover-bg: #e5e7eb;
      --lrs-btn-primary-hover-bg: #1d4ed8;
      --lrs-btn-border: #cbd5e1;
      --lrs-input-bg: #ffffff;
      --lrs-tab-track: #eef2f6;
      --lrs-tab-active-bg: #ffffff;
      --lrs-dot-ok: #16a34a;
      --lrs-dot-warn: #d97706;
      --lrs-dropzone-bg: #f8fafc;
      --lrs-dropzone-active-bg: #eff6ff;
      --lrs-dropzone-active-border: #2563eb;
      --lrs-sample-bg: #f1f5f9;
      --lrs-shadow: 0 14px 36px rgba(15, 23, 42, 0.18);
      --lrs-info-bg: #eff6ff;
      --lrs-info-border: #93c5fd;
      --lrs-info-fg: #1e40af;
      --lrs-success-bg: #f0fdf4;
      --lrs-success-border: #86efac;
      --lrs-success-fg: #166534;
      --lrs-warning-bg: #fffbeb;
      --lrs-warning-border: #fcd34d;
      --lrs-warning-fg: #92400e;
      --lrs-error-bg: #fef2f2;
      --lrs-error-border: #fca5a5;
      --lrs-error-fg: #991b1b;
    }
    .lrs-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 10px;
      flex-shrink: 0;
    }
    .lrs-title {
      margin: 0;
      font-weight: 600;
      font-size: 14.5px;
    }
    .lrs-close {
      background: transparent;
      border: none;
      color: inherit;
      opacity: 0.75;
      cursor: pointer;
      font-size: 14px;
      padding: 2px 6px;
      border-radius: 5px;
    }
    .lrs-close:hover {
      opacity: 1;
      background: var(--lrs-surface-hover);
    }
    .lrs-tab:focus-visible,
    .lrs-btn:focus-visible,
    .lrs-close:focus-visible,
    .lrs-book-item:focus-visible,
    .lrs-preview-dismiss:focus-visible,
    .lrs-preview-ignore-btn:focus-visible,
    .lrs-link-btn:focus-visible,
    select:focus-visible,
    input:focus-visible,
    input[type="checkbox"]:focus-visible,
    summary:focus-visible {
      outline: 2px solid #2563eb;
      outline-offset: 2px;
    }
    .lrs-body {
      display: flex;
      flex-direction: column;
      gap: 9px;
      overflow-y: auto;
      padding-right: 1px;
    }
    .lrs-tabs {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 4px;
      padding: 3px;
      border-radius: 9px;
      background: var(--lrs-tab-track);
      border: 1px solid var(--lrs-border);
    }
    .lrs-tab {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 1px;
      padding: 6px 8px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--lrs-fg-muted);
      cursor: pointer;
      font-family: inherit;
      text-align: center;
    }
    .lrs-tab:hover:not(:disabled):not(.lrs-tab-active) {
      color: var(--lrs-fg);
      background: var(--lrs-surface-hover);
    }
    .lrs-tab:disabled {
      opacity: 0.55;
      cursor: wait;
    }
    .lrs-tab-active {
      background: var(--lrs-tab-active-bg);
      color: var(--lrs-fg);
      border-color: var(--lrs-border);
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.14);
    }
    .lrs-tab-label {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 12.5px;
      font-weight: 600;
      line-height: 1.25;
    }
    .lrs-tab-sub {
      font-size: 10.5px;
      line-height: 1.2;
      opacity: 0.85;
    }
    .lrs-tab-dot,
    .lrs-status-dot {
      display: inline-block;
      width: 7px;
      height: 7px;
      border-radius: 999px;
      flex-shrink: 0;
      background: var(--lrs-dot-ok);
    }
    .lrs-status-dot-warn {
      background: var(--lrs-dot-warn);
    }
    .lrs-tabpanel {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .lrs-tabpanel[hidden] {
      display: none;
    }
    .lrs-tab-intro {
      margin: 0;
      font-size: 12.5px;
      color: var(--lrs-fg-muted);
      line-height: 1.4;
    }
    .lrs-file-actions {
      display: grid;
      grid-template-columns: 1.3fr 1fr;
      gap: 6px;
    }
    .lrs-dropzone {
      padding: 12px 10px;
      border-radius: 8px;
      border: 1.5px dashed var(--lrs-btn-border);
      background: var(--lrs-dropzone-bg);
      color: var(--lrs-fg-muted);
      font-size: 12px;
      text-align: center;
      transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
    }
    .lrs-dropzone-active {
      background: var(--lrs-dropzone-active-bg);
      border-color: var(--lrs-dropzone-active-border);
      color: var(--lrs-info-fg);
    }
    .lrs-autosync-pill {
      align-self: flex-start;
      font-size: 11.5px;
      font-weight: 500;
      padding: 3px 9px;
      border-radius: 999px;
      border: 1px solid var(--lrs-success-border);
      background: var(--lrs-success-bg);
      color: var(--lrs-success-fg);
    }
    .lrs-server-card,
    .lrs-connect-card {
      background: var(--lrs-surface);
      border: 1px solid var(--lrs-border);
      border-radius: 8px;
      padding: 10px 11px;
      display: flex;
      flex-direction: column;
      gap: 7px;
    }
    .lrs-server-card-header {
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .lrs-server-card-title-row {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .lrs-server-card-name,
    .lrs-connect-card-title {
      font-weight: 600;
      font-size: 13px;
    }
    .lrs-server-card-sub {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
      color: var(--lrs-fg-muted);
    }
    .lrs-server-card-meta {
      word-break: break-word;
    }
    .lrs-server-auth-pill {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 11px;
      border: 1px solid var(--lrs-border);
      background: rgba(128, 128, 128, 0.1);
      color: var(--lrs-fg-muted);
    }
    .lrs-server-auth-pill-warn {
      border-color: var(--lrs-warning-border);
      background: var(--lrs-warning-bg);
      color: var(--lrs-warning-fg);
    }
    .lrs-stability-pill {
      display: inline-block;
      margin-left: auto;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 10.5px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.02em;
      border: 1px solid var(--lrs-border);
      background: rgba(128, 128, 128, 0.12);
      color: var(--lrs-fg-muted);
      cursor: help;
    }
    .lrs-stability-pill-beta {
      border-color: var(--lrs-info-border);
      background: var(--lrs-info-bg);
      color: var(--lrs-info-fg);
    }
    .lrs-stability-pill-unofficial {
      border-color: var(--lrs-warning-border);
      background: var(--lrs-warning-bg);
      color: var(--lrs-warning-fg);
    }
    .lrs-server-expired {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 7px 8px;
      border-radius: 6px;
      border: 1px solid var(--lrs-warning-border);
      background: var(--lrs-warning-bg);
      color: var(--lrs-warning-fg);
      font-size: 12px;
    }
    .lrs-server-card-actions {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 5px;
    }
    .lrs-server-card-extra {
      display: flex;
      gap: 5px;
    }
    .lrs-server-resync-btn {
      font-size: 11.5px;
      padding: 5px 8px;
    }
    .lrs-drawer {
      background: var(--lrs-surface);
      border: 1px solid var(--lrs-border);
      border-radius: 8px;
      padding: 10px 11px;
    }
    .lrs-setup-form {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin: 0;
    }
    .lrs-drawer-title {
      font-weight: 600;
      font-size: 13px;
    }
    .lrs-field {
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .lrs-field-label {
      font-size: 12px;
      font-weight: 500;
      color: var(--lrs-fg-muted);
    }
    .lrs-field-help {
      font-size: 11.5px;
      color: var(--lrs-fg-muted);
      line-height: 1.3;
    }
    .lrs-checkbox-row {
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 12px;
      color: var(--lrs-fg);
      cursor: pointer;
    }
    .lrs-input {
      width: 100%;
      box-sizing: border-box;
      padding: 7px 8px;
      border-radius: 6px;
      border: 1px solid var(--lrs-btn-border);
      background: var(--lrs-input-bg);
      color: var(--lrs-fg);
      font-size: 12.5px;
      font-family: inherit;
    }
    .lrs-input:focus {
      outline: 2px solid #2563eb;
      outline-offset: -1px;
    }
    .lrs-select {
      cursor: pointer;
      appearance: auto;
    }
    .lrs-select:disabled {
      opacity: 0.55;
      cursor: wait;
    }
    .lrs-drawer-note {
      font-size: 12px;
      color: var(--lrs-fg-muted);
      line-height: 1.35;
    }
    .lrs-drawer-error {
      font-size: 12.5px;
      color: var(--lrs-error-fg);
      background: var(--lrs-error-bg);
      border: 1px solid var(--lrs-error-border);
      border-radius: 6px;
      padding: 6px 8px;
    }
    .lrs-drawer-actions {
      display: flex;
      gap: 6px;
    }
    .lrs-btn {
      width: 100%;
      box-sizing: border-box;
      padding: 7px 10px;
      border-radius: 7px;
      border: 1px solid var(--lrs-btn-border);
      background: var(--lrs-btn-bg);
      color: inherit;
      font-size: 12.5px;
      font-weight: 500;
      cursor: pointer;
      text-align: center;
    }
    .lrs-btn:hover:not(:disabled) {
      background: var(--lrs-btn-hover-bg);
    }
    .lrs-btn:disabled {
      opacity: 0.55;
      cursor: wait;
    }
    .lrs-btn-primary {
      background: #2563eb;
      border-color: #1d4ed8;
      color: #ffffff;
    }
    .lrs-btn-primary:hover:not(:disabled) {
      background: var(--lrs-btn-primary-hover-bg);
    }
    .lrs-btn-warn {
      background: var(--lrs-warning-bg);
      border-color: var(--lrs-warning-border);
      color: var(--lrs-warning-fg);
    }
    .lrs-btn-warn:hover:not(:disabled) {
      border-color: var(--lrs-warning-fg);
    }
    .lrs-btn-cancel {
      background: var(--lrs-error-bg);
      border-color: var(--lrs-error-border);
      color: var(--lrs-error-fg);
    }
    .lrs-btn-cancel:hover:not(:disabled) {
      background: var(--lrs-error-bg);
      border-color: var(--lrs-error-fg);
    }
    .lrs-btn-subtle {
      background: transparent;
    }
    .lrs-btn-subtle:hover:not(:disabled) {
      background: var(--lrs-surface-hover);
    }
    .lrs-status {
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 12.5px;
      line-height: 1.4;
      padding: 7px 9px;
      border-radius: 7px;
      border: 1px solid var(--lrs-info-border);
      background: var(--lrs-info-bg);
      color: var(--lrs-info-fg);
      word-break: break-word;
    }
    .lrs-status[data-level="success"] {
      border-color: var(--lrs-success-border);
      background: var(--lrs-success-bg);
      color: var(--lrs-success-fg);
    }
    .lrs-status[data-level="warning"] {
      border-color: var(--lrs-warning-border);
      background: var(--lrs-warning-bg);
      color: var(--lrs-warning-fg);
    }
    .lrs-status[data-level="error"] {
      border-color: var(--lrs-error-border);
      background: var(--lrs-error-bg);
      color: var(--lrs-error-fg);
    }
    .lrs-spinner {
      width: 13px;
      height: 13px;
      border-radius: 999px;
      border: 2px solid currentColor;
      border-right-color: transparent;
      flex-shrink: 0;
      animation: lrs-spin 0.75s linear infinite;
    }
    @keyframes lrs-spin {
      to {
        transform: rotate(360deg);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .lrs-spinner {
        animation: none;
        border-right-color: currentColor;
        opacity: 0.65;
      }
      .lrs-dropzone {
        transition: none;
      }
    }
    .lrs-summary {
      font-size: 12.5px;
      color: var(--lrs-fg-muted);
      line-height: 1.4;
      word-break: break-word;
    }
    .lrs-warnings {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 7px 9px;
      border-radius: 7px;
      border: 1px solid var(--lrs-warning-border);
      background: var(--lrs-warning-bg);
      color: var(--lrs-warning-fg);
      font-size: 12.5px;
      line-height: 1.35;
      word-break: break-word;
    }
    .lrs-warnings summary {
      cursor: pointer;
      font-weight: 500;
    }
    .lrs-warning-list {
      margin: 6px 0 0;
      padding-left: 16px;
      display: flex;
      flex-direction: column;
      gap: 3px;
      max-height: 140px;
      overflow-y: auto;
    }
    .lrs-error-single,
    .lrs-errors {
      padding: 7px 9px;
      border-radius: 7px;
      border: 1px solid var(--lrs-error-border);
      background: var(--lrs-error-bg);
      color: var(--lrs-error-fg);
      font-size: 12.5px;
      line-height: 1.35;
      word-break: break-word;
    }
    .lrs-errors summary {
      cursor: pointer;
      font-weight: 500;
    }
    .lrs-error-list {
      margin: 6px 0 0;
      padding-left: 16px;
      display: flex;
      flex-direction: column;
      gap: 3px;
      max-height: 140px;
      overflow-y: auto;
    }
    .lrs-preview {
      background: var(--lrs-surface);
      border: 1px solid var(--lrs-border);
      border-radius: 8px;
      padding: 10px 11px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .lrs-preview-banner {
      padding: 6px 9px;
      border-radius: 6px;
      border: 1px solid var(--lrs-info-border);
      background: var(--lrs-info-bg);
      color: var(--lrs-info-fg);
      font-size: 12px;
      font-weight: 600;
      text-align: center;
    }
    .lrs-preview-context {
      font-size: 11.5px;
      color: var(--lrs-fg-muted);
      word-break: break-word;
    }
    .lrs-preview-totals {
      font-size: 12.5px;
      font-weight: 600;
      color: var(--lrs-fg);
      line-height: 1.35;
    }
    .lrs-preview-empty {
      padding: 7px 9px;
      border-radius: 6px;
      border: 1px solid var(--lrs-success-border);
      background: var(--lrs-success-bg);
      color: var(--lrs-success-fg);
      font-size: 12px;
      line-height: 1.35;
    }
    .lrs-schema-details {
      font-size: 11.5px;
      color: var(--lrs-fg-muted);
    }
    .lrs-schema-details summary {
      cursor: pointer;
      font-weight: 500;
    }
    .lrs-schema-details .lrs-badges {
      margin-top: 5px;
    }
    .lrs-badges {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .lrs-badge {
      display: inline-block;
      font-size: 11.5px;
      padding: 2px 6px;
      border-radius: 999px;
      border: 1px solid transparent;
    }
    .lrs-badge-ok {
      background: var(--lrs-success-bg);
      border-color: var(--lrs-success-border);
      color: var(--lrs-success-fg);
    }
    .lrs-badge-warn {
      background: var(--lrs-warning-bg);
      border-color: var(--lrs-warning-border);
      color: var(--lrs-warning-fg);
    }
    .lrs-preview-samples {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .lrs-preview-samples-label {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--lrs-fg-muted);
    }
    .lrs-sample-card {
      display: flex;
      flex-direction: column;
      gap: 3px;
      padding: 6px 8px;
      border-radius: 6px;
      border: 1px solid var(--lrs-border);
      background: var(--lrs-sample-bg);
      font-size: 12px;
      word-break: break-word;
    }
    .lrs-sample-header {
      display: flex;
      align-items: center;
      gap: 4px;
      font-weight: 600;
      font-size: 11.5px;
    }
    .lrs-sample-book {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .lrs-sample-parent {
      color: var(--lrs-fg);
      line-height: 1.35;
    }
    .lrs-sample-child {
      margin-left: 10px;
      padding-left: 8px;
      border-left: 2px solid var(--lrs-border);
      color: var(--lrs-fg-muted);
      font-size: 11.5px;
      line-height: 1.35;
    }
    .lrs-preview-select-all-row {
      font-weight: 500;
      color: var(--lrs-fg-muted);
      padding: 0 2px;
    }
    .lrs-preview-filter {
      padding: 5px 8px;
      font-size: 12px;
    }
    .lrs-preview-list {
      margin: 0;
      padding: 0;
      list-style: none;
      display: flex;
      flex-direction: column;
      gap: 5px;
      max-height: 200px;
      overflow-y: auto;
    }
    .lrs-preview-item {
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 12.5px;
      padding: 5px 6px;
      border-radius: 5px;
      background: rgba(128, 128, 128, 0.08);
    }
    .lrs-preview-row-top {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .lrs-checkbox,
    .lrs-preview-checkbox {
      margin: 0;
      flex-shrink: 0;
      cursor: pointer;
      accent-color: #2563eb;
    }
    .lrs-checkbox:disabled,
    .lrs-preview-checkbox:disabled {
      cursor: wait;
    }
    .lrs-preview-book {
      font-weight: 500;
      word-break: break-word;
      flex: 1 1 auto;
      min-width: 0;
    }
    .lrs-preview-ignore-btn {
      margin-left: auto;
      flex-shrink: 0;
      background: transparent;
      border: 1px solid transparent;
      color: var(--lrs-fg-muted);
      font-size: 11px;
      font-weight: 500;
      padding: 1px 5px;
      border-radius: 4px;
      cursor: pointer;
    }
    .lrs-preview-ignore-btn:hover:not(:disabled) {
      color: var(--lrs-fg);
      border-color: var(--lrs-btn-border);
      background: var(--lrs-surface-hover);
    }
    .lrs-preview-ignore-btn:disabled {
      opacity: 0.55;
      cursor: wait;
    }
    .lrs-preview-counts {
      font-size: 12px;
      color: var(--lrs-fg-muted);
    }
    .lrs-preview-footer {
      display: grid;
      grid-template-columns: 1fr 1.35fr;
      gap: 6px;
      padding-top: 4px;
      border-top: 1px solid var(--lrs-border);
    }
    .lrs-preview-footer .lrs-btn:only-child {
      grid-column: 1 / -1;
    }
    .lrs-preview-dismiss {
      background: transparent;
      border: none;
      color: var(--lrs-fg-muted);
      cursor: pointer;
      font-size: 12.5px;
      padding: 1px 5px;
      border-radius: 4px;
    }
    .lrs-preview-dismiss:hover {
      color: var(--lrs-fg);
      background: var(--lrs-surface-hover);
    }
    .lrs-ignored-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      color: var(--lrs-fg-muted);
      background: var(--lrs-surface);
      border: 1px solid var(--lrs-border);
      border-radius: 6px;
      padding: 5px 8px;
    }
    .lrs-link-btn {
      background: transparent;
      border: none;
      padding: 0;
      color: var(--lrs-info-fg);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      text-decoration: none;
    }
    .lrs-link-btn:hover:not(:disabled) {
      text-decoration: underline;
    }
    .lrs-link-btn:disabled {
      opacity: 0.55;
      cursor: wait;
    }
    .lrs-pill,
    .lrs-pill-new {
      display: inline-block;
      font-size: 11px;
      font-weight: 500;
      padding: 0 5px;
      border-radius: 4px;
      margin-left: 4px;
      vertical-align: middle;
    }
    .lrs-pill-new {
      background: var(--lrs-info-bg);
      color: var(--lrs-info-fg);
      border: 1px solid var(--lrs-info-border);
    }
    .lrs-pill-muted {
      background: rgba(128, 128, 128, 0.14);
      color: var(--lrs-fg-muted);
      border: 1px solid var(--lrs-border);
    }
    .lrs-pill-warn {
      background: var(--lrs-warning-bg);
      color: var(--lrs-warning-fg);
      border: 1px solid var(--lrs-warning-border);
    }
    .lrs-section {
      display: flex;
      flex-direction: column;
      gap: 5px;
      border-top: 1px solid var(--lrs-border);
      padding-top: 9px;
    }
    .lrs-section-label {
      font-size: 12px;
      font-weight: 600;
      color: var(--lrs-fg-muted);
    }
    .lrs-book-list {
      display: flex;
      flex-direction: column;
      gap: 4px;
      max-height: 140px;
      overflow-y: auto;
    }
    .lrs-book-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      width: 100%;
      box-sizing: border-box;
      padding: 6px 8px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: var(--lrs-surface);
      color: var(--lrs-fg);
      font-size: 12.5px;
      cursor: pointer;
      text-align: left;
    }
    .lrs-book-item:hover {
      border-color: var(--lrs-btn-border);
      background: var(--lrs-surface-hover);
    }
    .lrs-book-title {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 500;
    }
    .lrs-book-meta {
      flex-shrink: 0;
      font-size: 12px;
      color: var(--lrs-fg-muted);
    }
    .lrs-history {
      background: var(--lrs-surface);
      border: 1px solid var(--lrs-border);
      border-radius: 8px;
      padding: 7px 9px;
      font-size: 12px;
      color: var(--lrs-fg);
    }
    .lrs-history summary {
      cursor: pointer;
      font-weight: 600;
      color: var(--lrs-fg-muted);
    }
    .lrs-history-list {
      margin: 6px 0 0;
      padding: 0;
      list-style: none;
      display: flex;
      flex-direction: column;
      gap: 4px;
      max-height: 140px;
      overflow-y: auto;
    }
    .lrs-history-item {
      display: flex;
      flex-direction: column;
      gap: 1px;
      padding: 4px 6px;
      border-radius: 5px;
      background: rgba(128, 128, 128, 0.08);
      word-break: break-word;
    }
    .lrs-history-item-title {
      font-weight: 500;
    }
    .lrs-history-item-meta {
      font-size: 11.5px;
      color: var(--lrs-fg-muted);
    }
    .lrs-history-item-error .lrs-history-item-meta {
      color: var(--lrs-error-fg);
    }
    .lrs-history-manifest {
      margin-top: 3px;
      font-size: 11.5px;
      color: var(--lrs-fg-muted);
    }
    .lrs-history-manifest summary {
      cursor: pointer;
      font-weight: 500;
      color: var(--lrs-fg-muted);
    }
    .lrs-history-manifest-summary,
    .lrs-history-manifest-text {
      margin-top: 3px;
      line-height: 1.35;
      word-break: break-word;
    }
    .lrs-history-manifest-list {
      margin: 3px 0 0;
      padding-left: 16px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .lrs-helper {
      font-size: 12px;
      color: var(--lrs-fg-muted);
      line-height: 1.35;
      padding: 0 2px;
    }
    .lrs-footer {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      border-top: 1px solid var(--lrs-border);
      padding-top: 8px;
    }
    .lrs-footer .lrs-btn {
      flex: 1 1 calc(50% - 3px);
      width: auto;
      min-width: 120px;
    }
  `;
}


export {
  UI_KEY,
  DEFAULT_PERSIST_TRUST_NOTE,
  escapeHtml,
  trustedHtml,
  html,
  formatAutoImportGuide,
  formatPreviewImpactSummary,
  computePreviewTotals,
  renderPanelHtml,
  getHostStyles,
  getIframeStyles,
  getHostStyles as getStyles
};

export default {
  UI_KEY,
  DEFAULT_PERSIST_TRUST_NOTE,
  escapeHtml,
  trustedHtml,
  html,
  formatAutoImportGuide,
  formatPreviewImpactSummary,
  computePreviewTotals,
  renderPanelHtml,
  getHostStyles,
  getIframeStyles,
  getStyles: getHostStyles
};
