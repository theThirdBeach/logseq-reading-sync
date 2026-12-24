(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.ReadingSyncUI = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const UI_KEY = "logseq-reading-sync-panel";
  const DEFAULT_UNCONFIGURED_STATUS =
    "Import a reading-notes file below, or connect a library server above.";
  const GET_STARTED_COPY =
    "Import reading notes from a file below (no server needed), or connect a remote library server. We never overwrite notes you've edited in Logseq.";

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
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
      }
      const added = Number(book && book.added) || 0;
      const updated = Number(book && book.updated) || 0;
      if (added + updated > 0) {
        anyBookHasChanges = true;
      }
      if (!isPreviewBookSelected(book)) {
        continue;
      }
      selectedCount += 1;
      totalAdded += added;
      totalUpdated += updated;
      totalUnchanged += Number(book && book.unchanged) || 0;
      totalSkipped += Number(book && book.skippedLocalEdit) || 0;
      totalSkippedDeleted += Number(book && book.skippedDeleted) || 0;
    }
    return {
      books,
      selectedCount,
      hasSelectableBooks,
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

  function formatPreviewTotalsLine(totals) {
    const count = totals.books.length;
    const bookLabel =
      totals.hasSelectableBooks && totals.selectedCount < count
        ? `${totals.selectedCount} of ${count} books selected`
        : `${count} ${count === 1 ? "book" : "books"}`;
    const parts = [bookLabel, `${totals.totalAdded} new`];
    if (totals.totalUpdated > 0) parts.push(`${totals.totalUpdated} updated`);
    parts.push(`${totals.totalUnchanged} already synced`);
    if (totals.totalSkipped > 0) parts.push(`${totals.totalSkipped} local edits kept`);
    if (totals.totalSkippedDeleted > 0) parts.push(`${totals.totalSkippedDeleted} deleted notes skipped`);
    return parts.join(" · ");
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
    const listText =
      names.length === 1
        ? names[0]
        : names.length === 2
        ? `${names[0]} and ${names[1]}`
        : `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
    return `Auto-detects files from ${listText}. Pick one or more files to preview.`;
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

  function renderSetupCallout(remoteAdapters, busy, showQuickSetup) {
    const preferred = getPreferredRemoteAdapter(remoteAdapters);
    const setupBtn = preferred
      ? `<button type="button" class="lrs-btn lrs-btn-primary" id="lrs-open-setup-btn" aria-expanded="${
          showQuickSetup ? "true" : "false"
        }" aria-controls="lrs-setup-drawer" ${busy ? "disabled" : ""}>
          ${escapeHtml(`Set Up ${preferred.name || "Library Server"}`)}
        </button>`
      : "";

    return `
      <div class="lrs-setup" id="lrs-setup-callout">
        <h3 class="lrs-setup-title">Get Started</h3>
        <p class="lrs-setup-text">${escapeHtml(GET_STARTED_COPY)}</p>
        ${setupBtn}
      </div>
    `;
  }

  function renderQuickSetupDrawer(state, remoteAdapters) {
    if (!state || !state.showQuickSetup) return "";
    const busy = Boolean(state.busy);
    const values = state.quickSetupValues || {};
    const urlVal = values.url || "";
    const usernameVal = values.username || "";
    const hasSavedPassword = Boolean(state.hasSavedPassword);
    const drawerError = state.quickSetupError || "";
    const preferred = getPreferredRemoteAdapter(remoteAdapters || []);
    const targetName = state.quickSetupTargetName || (preferred && preferred.name) || "Library Server";
    const qs = state && state.quickSetup && typeof state.quickSetup === "object" ? state.quickSetup : {};
    const drawerTitle = qs.title || `${targetName} Sign-In`;
    const urlPlaceholder = qs.urlPlaceholder || "https://books.example.com";
    const usernamePlaceholder =
      qs.usernamePlaceholder || state.quickSetupUsernamePlaceholder || "Your web login";
    const passwordPlaceholder = hasSavedPassword
      ? "Leave blank to keep saved password"
      : qs.passwordPlaceholder || "Enter password";
    const drawerNote =
      qs.note || "Saved unencrypted on this computer in Logseq's plugin settings.";

    return `
      <div class="lrs-drawer" id="lrs-setup-drawer" aria-label="${escapeHtml(drawerTitle)}">
        <form id="lrs-setup-form" class="lrs-setup-form" novalidate>
          <div class="lrs-drawer-title">${escapeHtml(drawerTitle)}</div>
          <label class="lrs-field">
            <span class="lrs-field-label">Server URL</span>
            <input
              type="text"
              inputmode="url"
              class="lrs-input"
              id="lrs-setup-url"
              placeholder="${escapeHtml(urlPlaceholder)}"
              autocomplete="url"
              value="${escapeHtml(urlVal)}"
              ${busy ? "disabled" : ""}
            />
          </label>
          <label class="lrs-field">
            <span class="lrs-field-label">Web Username</span>
            <input
              type="text"
              class="lrs-input"
              id="lrs-setup-username"
              placeholder="${escapeHtml(usernamePlaceholder)}"
              autocomplete="username"
              value="${escapeHtml(usernameVal)}"
              ${busy ? "disabled" : ""}
            />
          </label>
          <label class="lrs-field">
            <span class="lrs-field-label">Web Password</span>
            <input
              type="password"
              class="lrs-input"
              id="lrs-setup-password"
              placeholder="${escapeHtml(passwordPlaceholder)}"
              autocomplete="current-password"
              ${busy ? "disabled" : ""}
            />
          </label>
          <div class="lrs-drawer-note">${escapeHtml(drawerNote)}</div>
          ${
            drawerError
              ? `<div class="lrs-drawer-error" id="lrs-setup-error" role="alert">${escapeHtml(drawerError)}</div>`
              : ""
          }
          <div class="lrs-drawer-actions">
            <button type="submit" class="lrs-btn lrs-btn-primary" id="lrs-setup-save-btn" ${busy ? "disabled" : ""}>
              ${busy ? "Testing…" : "Save &amp; Test"}
            </button>
            <button type="button" class="lrs-btn lrs-btn-subtle" id="lrs-setup-cancel-btn" ${busy ? "disabled" : ""}>
              Close
            </button>
          </div>
        </form>
      </div>
    `;
  }

  function renderRemoteActions(configuredRemotes, busy, demotePrimary) {
    if (configuredRemotes.length === 0) return "";
    const parts = [];
    const primaryClass = demotePrimary ? "lrs-btn" : "lrs-btn lrs-btn-primary";

    if (configuredRemotes.length === 1) {
      parts.push(`
        <button type="button" class="${primaryClass}" id="lrs-sync-btn" ${busy ? "disabled" : ""}>
          ${busy ? "Working…" : "Sync Now"}
        </button>
      `);
    } else {
      for (let i = 0; i < configuredRemotes.length; i++) {
        const adapter = configuredRemotes[i];
        const btnId = i === 0 ? "lrs-sync-btn" : `lrs-sync-btn-${escapeHtml(adapter.id)}`;
        parts.push(`
          <button
            type="button"
            class="${primaryClass}"
            id="${btnId}"
            data-remote-sync-id="${escapeHtml(adapter.id)}"
            ${busy ? "disabled" : ""}
          >
            ${busy ? "Working…" : `Sync ${escapeHtml(adapter.name)}`}
          </button>
        `);
      }
    }

    parts.push(`
      <div class="lrs-action-row">
        <button type="button" class="lrs-btn" id="lrs-preview-btn" ${busy ? "disabled" : ""}>
          Preview Changes
        </button>
        <button type="button" class="lrs-btn" id="lrs-test-btn" ${busy ? "disabled" : ""}>
          ${configuredRemotes.length > 1 ? "Test Connections" : "Test Connection"}
        </button>
      </div>
    `);

    return parts.join("");
  }

  function renderPreviewCard(preview, busy) {
    if (!preview) return "";
    const report =
      preview.schemaReport && typeof preview.schemaReport === "object"
        ? preview.schemaReport
        : null;
    const totals = computePreviewTotals(preview);
    const books = totals.books;
    const missingProps = report && Array.isArray(report.missingProperties) ? report.missingProperties : [];
    const matchedProps = report && Array.isArray(report.matchedProperties) ? report.matchedProperties : [];

    const badges = [];
    let hasSkippedOptionalProps = false;
    if (report) {
      if (report.isDbGraph) {
        if (report.bookTag) {
          const cls = report.matchedBookTag ? "lrs-badge-ok" : "lrs-badge-warn";
          const label = report.matchedBookTag ? `#${report.bookTag} matched` : `#${report.bookTag} will be created`;
          badges.push(`<span class="lrs-badge ${cls}">${escapeHtml(label)}</span>`);
        }
        if (matchedProps.length > 0) {
          badges.push(
            `<span class="lrs-badge lrs-badge-ok">Matched: ${escapeHtml(matchedProps.join(", "))}</span>`
          );
        }
        if (report.quoteTagMatched) {
          const quoteTagName = String(report.quoteTagName || "Quote").replace(/^#+/, "") || "Quote";
          badges.push(`<span class="lrs-badge lrs-badge-ok">#${escapeHtml(quoteTagName)}</span>`);
        }
        if (report.locationMatched) {
          const locationPropertyName = report.locationPropertyName || "Location";
          badges.push(`<span class="lrs-badge lrs-badge-ok">${escapeHtml(locationPropertyName)}</span>`);
        }
        if (report.sourceMatched) {
          const sourcePropertyName = report.sourcePropertyName || "Source";
          badges.push(`<span class="lrs-badge lrs-badge-ok">${escapeHtml(sourcePropertyName)}</span>`);
        }
        if (missingProps.length > 0) {
          hasSkippedOptionalProps = true;
          badges.push(
            `<span class="lrs-badge lrs-badge-warn">Extra book details skipped (not in your graph yet): ${escapeHtml(
              missingProps.join(", ")
            )}</span>`
          );
        }
      } else {
        badges.push(`<span class="lrs-badge lrs-badge-ok">Markdown graph</span>`);
      }
    }

    const badgesHtml = badges.length > 0 ? `<div class="lrs-badges">${badges.join("")}</div>` : "";
    const optionalPropsHelper = hasSkippedOptionalProps
      ? `<div class="lrs-helper">To fill these automatically, turn on 'Create missing metadata properties' under Settings → Logseq Property Mapping.</div>`
      : "";
    const emptyMessage = preview.emptyHint ? String(preview.emptyHint) : "Nothing new to sync.";

    const totalsHtml =
      books.length > 0
        ? `<div class="lrs-preview-totals">${escapeHtml(formatPreviewTotalsLine(totals))}</div>`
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
                return `<li class="lrs-preview-item"><div class="lrs-preview-row-top"><input type="checkbox" class="lrs-preview-checkbox" data-preview-book-id="${extId}" ${checkedAttr} ${disabledAttr} aria-label="Include ${escapeHtml(
                  title
                )}" /><span class="lrs-preview-book">${escapeHtml(
                  displayTitle
                )}${pillsHtml}</span><button type="button" class="lrs-preview-ignore-btn" data-ignore-book-id="${extId}" data-ignore-book-title="${escapeHtml(
                  title
                )}" ${disabledAttr}>Ignore</button></div>${summaryHtml}</li>`;
              }
              return `<li class="lrs-preview-item"><span class="lrs-preview-book">${escapeHtml(
                displayTitle
              )}${pillsHtml}</span>${summaryHtml}</li>`;
            })
            .join("")}</ul>`
        : `<div class="lrs-preview-empty">${escapeHtml(emptyMessage)}</div>`;

    const isFilePreview = preview.sourceType === "file";
    const confirmLabel = preview.confirmLabel || (isFilePreview ? "Confirm & Import" : "Confirm & Sync");
    const busyConfirmLabel = isFilePreview ? "Importing…" : "Syncing…";
    const noSelectionMessage = totals.anyBookHasChanges
      ? "Select at least one book with changes to sync."
      : emptyMessage;

    const footerAction = totals.hasChanges
      ? `<button type="button" class="lrs-btn lrs-btn-primary" id="lrs-confirm-sync-btn" ${busy ? "disabled" : ""}>
          ${busy ? escapeHtml(busyConfirmLabel) : escapeHtml(confirmLabel)}
        </button>`
      : books.length > 0
      ? `<div class="lrs-preview-empty">${escapeHtml(noSelectionMessage)}</div>`
      : "";

    return `
      <div class="lrs-preview" id="lrs-preview-card">
        <div class="lrs-preview-header">
          <span class="lrs-preview-title">Preview Changes</span>
          <button type="button" class="lrs-preview-dismiss" id="lrs-preview-dismiss-btn" title="Dismiss preview" aria-label="Dismiss preview">✕</button>
        </div>
        ${badgesHtml}
        ${optionalPropsHelper}
        ${totalsHtml}
        ${bookRows}
        ${footerAction}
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
        return `<li class="${itemClass}"><span class="lrs-history-item-title">${escapeHtml(
          headerParts.join(" · ")
        )}</span><span class="lrs-history-item-meta">${escapeHtml(metaText)}</span></li>`;
      })
      .join("");

    return `
      <details class="lrs-history" id="lrs-sync-history">
        <summary>Recent Sync Activity (${history.length})</summary>
        <ul class="lrs-history-list">${items}</ul>
      </details>
    `;
  }

  function renderFileAdapters(fileAdapters, selectedFileSource, busy) {
    if (fileAdapters.length === 0) return "";
    const selectedAdapter = getSelectedFileAdapter(fileAdapters, selectedFileSource);
    const activeValue = selectedAdapter ? selectedAdapter.id : "auto";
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
    return `
      <div class="lrs-section lrs-file-section" id="lrs-file-section">
        <div class="lrs-section-label">Import Reading Notes</div>
        <label class="lrs-field-label" for="lrs-file-source-select">Choose your e-reader or app</label>
        <select class="lrs-input lrs-select" id="lrs-file-source-select" ${busy ? "disabled" : ""}>
          ${optionsHtml}
        </select>
        <button type="button" class="lrs-btn" id="lrs-import-file-btn" ${busy ? "disabled" : ""}>Import Reading Notes…</button>
        <div class="lrs-helper" id="lrs-import-guide">${escapeHtml(guideText)}</div>
      </div>
    `;
  }

  function renderHiddenFileInputs(fileAdapters, selectedFileSource) {
    if (fileAdapters.length === 0) return "";
    const selectedAdapter = getSelectedFileAdapter(fileAdapters, selectedFileSource);
    const accept = computeFileAccept(fileAdapters, selectedAdapter);
    return `<input type="file" class="lrs-file-input" id="lrs-file-input-unified" accept="${escapeHtml(
      accept
    )}" multiple hidden />`;
  }

  function renderPanelHtml(state) {
    const s = state || {};
    const busy = Boolean(s.busy);
    const showQuickSetup = Boolean(s.showQuickSetup);
    const hasCompletedManualSync = Boolean(s.hasCompletedManualSync);
    const remoteAdapters = getRemoteAdaptersFromState(s);
    const configuredRemotes = remoteAdapters.filter((a) => a && a.configured);
    const fileAdapters = getFileAdaptersFromState(s);
    const selectedFileSource = typeof s.selectedFileSource === "string" ? s.selectedFileSource : "auto";
    const hasNoConfiguredRemotes = configuredRemotes.length === 0;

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

    const showSetupCallout = hasNoConfiguredRemotes && !showQuickSetup && !hasCompletedManualSync;
    const showFooterConnectBtn =
      hasNoConfiguredRemotes && hasCompletedManualSync && remoteAdapters.length > 0;
    const showFooterUpdateBtn = !hasNoConfiguredRemotes;
    const showFullResyncBtn = configuredRemotes.length > 0 && s.hasCursor === true;
    const showResetTombstonesBtn = s.skipDeletedEntries === true;

    const previewTotals = s.preview ? computePreviewTotals(s.preview) : null;
    const hasActionablePreview = Boolean(previewTotals && previewTotals.hasChanges);

    const cancelBtn = busy
      ? `<button type="button" class="lrs-btn lrs-btn-cancel" id="lrs-cancel-btn">Cancel</button>`
      : "";
    const showActions = !hasNoConfiguredRemotes || busy;
    const actionsHtml = showActions
      ? `<div class="lrs-actions">
            ${renderRemoteActions(configuredRemotes, busy, hasActionablePreview)}
            ${cancelBtn}
          </div>`
      : "";

    const spinnerHtml = busy ? `<span class="lrs-spinner" aria-hidden="true"></span>` : "";

    let footerSetupBtn = "";
    if (showFooterUpdateBtn) {
      footerSetupBtn = `<button type="button" class="lrs-btn lrs-btn-subtle" id="lrs-open-setup-btn" aria-expanded="${
        showQuickSetup ? "true" : "false"
      }" aria-controls="lrs-setup-drawer" ${busy ? "disabled" : ""}>Update Login</button>`;
    } else if (showFooterConnectBtn) {
      footerSetupBtn = `<button type="button" class="lrs-btn lrs-btn-subtle" id="lrs-open-setup-btn" aria-expanded="${
        showQuickSetup ? "true" : "false"
      }" aria-controls="lrs-setup-drawer" ${busy ? "disabled" : ""}>Connect a server</button>`;
    }
    const fullResyncBtn = showFullResyncBtn
      ? `<button type="button" class="lrs-btn lrs-btn-subtle" id="lrs-full-resync-btn" title="Re-checks every book from the start — already synced notes won't duplicate." ${
          busy ? "disabled" : ""
        }>Full Resync</button>`
      : "";
    const resetTombstonesBtn = showResetTombstonesBtn
      ? `<button type="button" class="lrs-btn lrs-btn-subtle" id="lrs-reset-tombstones-btn" title="Clears deleted-note memory so notes you deleted in Logseq can be re-imported on the next sync." ${
          busy ? "disabled" : ""
        }>Forget deleted notes</button>`
      : "";

    return `
      <div class="lrs-backdrop" id="lrs-backdrop"></div>
      <div class="lrs-panel" id="lrs-panel" role="dialog" aria-modal="true" aria-labelledby="lrs-title">
        <div class="lrs-header">
          <h2 class="lrs-title" id="lrs-title">Reading Sync</h2>
          <button type="button" class="lrs-close" id="lrs-close-btn" title="Close" aria-label="Close">✕</button>
        </div>

        <div class="lrs-body">
          ${showSetupCallout ? renderSetupCallout(remoteAdapters, busy, showQuickSetup) : ""}
          ${renderQuickSetupDrawer(s, remoteAdapters)}
          ${actionsHtml}

          <div class="lrs-status" id="lrs-status" data-level="${escapeHtml(statusLevel)}" role="status">
            ${spinnerHtml}<span id="lrs-status-text">${escapeHtml(statusText)}</span>
          </div>
          <div class="lrs-summary" id="lrs-summary" ${lastSummary ? "" : 'style="display:none"'}>
            ${escapeHtml(lastSummary)}
          </div>

          ${renderWarnings(warnings)}
          ${renderErrors(errors)}
          ${renderPreviewCard(s.preview, busy)}
          ${renderIgnoredBooks(s, busy)}
          ${renderRecentBooks(recentBooks)}
          ${renderSyncHistory(syncHistory)}
          ${renderFileAdapters(fileAdapters, selectedFileSource, busy)}

          <div class="lrs-footer">
            ${footerSetupBtn}
            ${fullResyncBtn}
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
        width: 344px;
        max-width: calc(100vw - 36px);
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
      .lrs-btn:focus-visible,
      .lrs-close:focus-visible,
      .lrs-book-item:focus-visible,
      .lrs-preview-dismiss:focus-visible,
      .lrs-preview-ignore-btn:focus-visible,
      .lrs-link-btn:focus-visible,
      select:focus-visible,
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
      .lrs-setup {
        background: var(--lrs-surface);
        border: 1px solid var(--lrs-border);
        border-radius: 8px;
        padding: 10px 11px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .lrs-setup-title {
        margin: 0;
        font-weight: 600;
        font-size: 13px;
      }
      .lrs-setup-text {
        margin: 0;
        font-size: 12.5px;
        color: var(--lrs-fg-muted);
        line-height: 1.4;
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
      .lrs-actions {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .lrs-action-row {
        display: grid;
        grid-template-columns: 1fr 1fr;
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
        padding: 9px 10px;
        display: flex;
        flex-direction: column;
        gap: 7px;
      }
      .lrs-preview-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .lrs-preview-title {
        font-weight: 600;
        font-size: 12.5px;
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
      .lrs-preview-totals {
        font-size: 12px;
        font-weight: 500;
        color: var(--lrs-fg-muted);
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
      .lrs-preview-checkbox {
        margin: 0;
        flex-shrink: 0;
        cursor: pointer;
        accent-color: #2563eb;
      }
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
      .lrs-preview-empty {
        font-size: 12.5px;
        color: var(--lrs-fg-muted);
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
      .lrs-file-section {
        gap: 6px;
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

  return {
    UI_KEY,
    escapeHtml,
    renderPanelHtml,
    getHostStyles,
    getIframeStyles,
    getStyles: getHostStyles
  };
});
