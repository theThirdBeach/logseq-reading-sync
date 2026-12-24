"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ui = require("../src/ui");

const ROOT = path.resolve(__dirname, "..");

test("XSS escaping protects book titles, errors, filenames, and export guides", () => {
  const payload = `<script>alert("xss")</script>'<img src=x onerror=alert(1)>`;
  const escaped = ui.escapeHtml(payload);
  assert.equal(escaped.includes("<script>"), false);
  assert.equal(escaped.includes("<img"), false);
  assert.equal(escaped.includes("&lt;script&gt;"), true);
  assert.equal(escaped.includes("&quot;xss&quot;"), true);
  assert.equal(escaped.includes("&#39;"), true);

  const html = ui.renderPanelHtml({
    remoteAdapters: [{ id: "grimmory", name: "Grimmory", configured: true }],
    fileAdapters: [
      {
        id: "evil-file",
        name: payload,
        fileAccept: ".json",
        multipleFiles: true,
        exportGuide: payload
      }
    ],
    recentBooks: [{ title: payload, pageName: payload, added: 1, updated: 0 }],
    errors: [payload],
    warnings: [payload],
    lastSummary: payload
  });

  assert.equal(html.includes("<script>"), false);
  assert.equal(html.includes("<img src=x"), false);
  assert.ok(html.includes("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;"));
});

test("generic Get Started view renders when no remote adapter is configured without Readest/OPDS copy", () => {
  const html = ui.renderPanelHtml({
    remoteAdapters: [{ id: "grimmory", name: "Grimmory", configured: false }],
    fileAdapters: []
  });

  assert.ok(html.includes('id="lrs-setup-callout"'));
  assert.ok(html.includes('<h3 class="lrs-setup-title">Get Started</h3>'));
  assert.ok(html.includes("Import reading notes from a file below (no server needed)"));
  assert.ok(html.includes("We never overwrite notes you&#39;ve edited in Logseq."));
  assert.equal(html.includes("Readest"), false);
  assert.equal(html.includes("OPDS"), false);
  assert.ok(html.includes('id="lrs-open-setup-btn"'));
  assert.ok(html.includes("Set Up Grimmory"));
  assert.match(html, /id="lrs-open-setup-btn"[^>]*aria-expanded="false"[^>]*aria-controls="lrs-setup-drawer"/);
  assert.equal(html.includes('class="lrs-actions"'), false);
  assert.equal(html.includes('id="lrs-sync-btn"'), false);
  assert.ok(html.includes("Import a reading-notes file below, or connect a library server above."));
});

test("hides #lrs-setup-callout while showQuickSetup is true and after hasCompletedManualSync", () => {
  const drawerOpenHtml = ui.renderPanelHtml({
    remoteAdapters: [{ id: "grimmory", name: "Grimmory", configured: false }],
    showQuickSetup: true,
    hasCompletedManualSync: false
  });
  assert.equal(drawerOpenHtml.includes('id="lrs-setup-callout"'), false);
  assert.ok(drawerOpenHtml.includes('id="lrs-setup-drawer"'));

  const fileOnlyUserHtml = ui.renderPanelHtml({
    remoteAdapters: [{ id: "grimmory", name: "Grimmory", configured: false }],
    showQuickSetup: false,
    hasCompletedManualSync: true
  });
  assert.equal(fileOnlyUserHtml.includes('id="lrs-setup-callout"'), false);
  assert.ok(fileOnlyUserHtml.includes('id="lrs-open-setup-btn"'));
  assert.ok(fileOnlyUserHtml.includes("Connect a server"));
  assert.match(fileOnlyUserHtml, /id="lrs-open-setup-btn"[^>]*aria-expanded="false"[^>]*aria-controls="lrs-setup-drawer"/);
  assert.equal((fileOnlyUserHtml.match(/id="lrs-open-setup-btn"/g) || []).length, 1);
});

test("renders dynamic remote buttons and unified Import Reading Notes selector with combined accept and auto guide", () => {
  const html = ui.renderPanelHtml({
    remoteAdapters: [
      { id: "grimmory", name: "Grimmory", configured: true },
      { id: "readwise", name: "Readwise", configured: true }
    ],
    fileAdapters: [
      {
        id: "libby",
        name: "Libby (Reading Journey)",
        fileAccept: ".json,.csv",
        multipleFiles: true,
        exportGuide: "In Libby: Shelf -> Export JSON."
      },
      {
        id: "koreader",
        name: "KOReader",
        fileAccept: ".sdr,.json",
        multipleFiles: false,
        exportGuide: "Select your KOReader sidecar file."
      }
    ]
  });

  assert.ok(html.includes('data-remote-sync-id="grimmory"'));
  assert.ok(html.includes("Sync Grimmory"));
  assert.ok(html.includes('data-remote-sync-id="readwise"'));
  assert.ok(html.includes("Sync Readwise"));
  assert.ok(html.includes("Preview Changes"));
  assert.equal(html.includes("Dry Run"), false);
  assert.ok(html.includes("Test Connections"));

  assert.ok(html.includes('id="lrs-file-section"'));
  assert.ok(html.includes('<div class="lrs-section-label">Import Reading Notes</div>'));
  assert.ok(html.includes('<label class="lrs-field-label" for="lrs-file-source-select">Choose your e-reader or app</label>'));
  assert.ok(html.includes('<option value="auto" selected>Auto-detect (all supported readers)</option>'));
  assert.ok(html.includes('<option value="libby">Libby (Reading Journey)</option>'));
  assert.ok(html.includes('<option value="koreader">KOReader</option>'));
  assert.ok(html.includes('id="lrs-import-file-btn"'));
  assert.ok(html.includes("Import Reading Notes…"));
  assert.equal(html.includes("JSON / CSV"), false);
  assert.equal(html.includes("lrs-file-btn-libby"), false);
  assert.equal(html.includes("lrs-file-btn-koreader"), false);
  assert.ok(html.includes('id="lrs-import-guide"'));
  assert.ok(html.includes("Auto-detects files from Libby and KOReader. Pick one or more files to preview."));
  assert.equal(html.includes("Export exports"), false);
  assert.match(html, /id="lrs-file-input-unified"[^>]*accept="\.json,\.csv,\.sdr"[^>]*multiple[^>]*hidden/);

  const fullGuideHtml = ui.renderPanelHtml({
    fileAdapters: [
      { id: "kindle", name: "Kindle", fileAccept: ".txt" },
      { id: "koreader", name: "KOReader", fileAccept: ".lua" },
      { id: "kobo", name: "Kobo", fileAccept: ".sqlite" },
      { id: "readest", name: "Readest", fileAccept: ".json" },
      { id: "moonplus", name: "Moon+ Reader", fileAccept: ".mrexpt" },
      { id: "libby", name: "Libby (Reading Journey)", fileAccept: ".json,.csv" },
      { id: "csv", name: "CSV / Universal Export", fileAccept: ".csv" }
    ]
  });
  assert.ok(
    fullGuideHtml.includes(
      "Auto-detects files from Kindle, KOReader, Kobo, Readest, Moon+ Reader, Libby, and CSV spreadsheets. Pick one or more files to preview."
    )
  );
  assert.equal(fullGuideHtml.includes("Export exports"), false);
});

test("switching selectedFileSource updates #lrs-import-guide and #lrs-file-input-unified accept", () => {
  const fileAdapters = [
    {
      id: "libby",
      name: "Libby",
      fileAccept: ".json,.csv",
      exportGuide: "In Libby: Shelf -> Export JSON."
    },
    {
      id: "koreader",
      name: "KOReader",
      fileAccept: ".lua,.sdr",
      exportGuide: "Select your KOReader sidecar file."
    }
  ];

  const selectedHtml = ui.renderPanelHtml({
    fileAdapters,
    selectedFileSource: "koreader"
  });
  assert.ok(selectedHtml.includes('<option value="koreader" selected>KOReader</option>'));
  assert.ok(selectedHtml.includes('<div class="lrs-helper" id="lrs-import-guide">Select your KOReader sidecar file.</div>'));
  assert.match(selectedHtml, /id="lrs-file-input-unified"[^>]*accept="\.lua,\.sdr"[^>]*multiple/);

  const unknownHtml = ui.renderPanelHtml({
    fileAdapters,
    selectedFileSource: "nonexistent"
  });
  assert.ok(unknownHtml.includes('<option value="auto" selected>Auto-detect (all supported readers)</option>'));
  assert.match(unknownHtml, /id="lrs-file-input-unified"[^>]*accept="\.json,\.csv,\.lua,\.sdr"/);
});

test("renders preview checkboxes, Ignore buttons, ignored books row, and skippedDeleted counts", () => {
  const evilTitle = `Evil <script>alert(1)</script> "Book"`;
  const html = ui.renderPanelHtml({
    remoteAdapters: [{ id: "grimmory", name: "Grimmory", configured: true }],
    ignoredBooks: [{ id: "ign-1", title: "Skipped Book" }],
    preview: {
      schemaReport: null,
      syncedBooks: [
        {
          externalBookId: "book-1",
          title: evilTitle,
          pageName: "Evil Book",
          selected: true,
          added: 2,
          updated: 1,
          unchanged: 3,
          skippedLocalEdit: 0,
          skippedDeleted: 2
        },
        {
          externalBookId: "book-2",
          title: "Second Book",
          pageName: "Second Book",
          selected: false,
          added: 5,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0
        }
      ]
    }
  });

  assert.match(
    html,
    /class="lrs-preview-checkbox"[^>]*data-preview-book-id="book-1"[^>]*checked[^>]*aria-label="Include Evil &lt;script&gt;alert\(1\)&lt;\/script&gt; &quot;Book&quot;"/
  );
  assert.match(
    html,
    /class="lrs-preview-ignore-btn"[^>]*data-ignore-book-id="book-1"[^>]*data-ignore-book-title="Evil &lt;script&gt;alert\(1\)&lt;\/script&gt; &quot;Book&quot;"[^>]*>Ignore</
  );
  assert.match(html, /class="lrs-preview-checkbox"[^>]*data-preview-book-id="book-2"(?![^>]*checked)/);
  assert.ok(html.includes("2 deleted notes skipped"));
  assert.ok(html.includes("1 of 2 books selected · 2 new · 1 updated · 3 already synced · 2 deleted notes skipped"));
  assert.ok(html.includes('id="lrs-confirm-sync-btn"'));
  assert.ok(html.includes('id="lrs-ignored-books"'));
  assert.ok(html.includes("1 ignored book"));
  assert.ok(html.includes('id="lrs-clear-ignored-btn"'));
});

test("excludes unchecked books from Confirm button visibility and keeps #lrs-sync-btn primary", () => {
  const html = ui.renderPanelHtml({
    remoteAdapters: [{ id: "grimmory", name: "Grimmory", configured: true }],
    preview: {
      schemaReport: null,
      syncedBooks: [
        {
          externalBookId: "book-1",
          title: "Unchecked With Changes",
          selected: false,
          added: 4,
          updated: 1,
          unchanged: 0
        },
        {
          externalBookId: "book-2",
          title: "Checked Up To Date",
          selected: true,
          added: 0,
          updated: 0,
          unchanged: 3
        }
      ]
    }
  });

  assert.equal(html.includes('id="lrs-confirm-sync-btn"'), false);
  assert.ok(html.includes("Select at least one book with changes to sync."));
  assert.match(html, /class="lrs-btn lrs-btn-primary" id="lrs-sync-btn"/);
  assert.ok(html.includes("1 of 2 books selected · 0 new · 3 already synced"));
});

test("renders collapsible Recent Sync Activity history and subtle Full Resync / Forget deleted notes buttons", () => {
  const html = ui.renderPanelHtml({
    remoteAdapters: [{ id: "grimmory", name: "Grimmory", configured: true }],
    hasCursor: true,
    skipDeletedEntries: true,
    syncHistory: [
      {
        timestamp: "2026-05-01T14:30:00Z",
        source: "Grimmory",
        bookCount: 2,
        added: 5,
        updated: 1,
        unchanged: 3,
        skippedLocalEdit: 1,
        skippedDeleted: 2,
        ok: true
      },
      {
        timestamp: "2026-05-01T15:00:00Z",
        source: "Bad <Source>",
        ok: false,
        error: "Auth <failed>"
      }
    ]
  });

  assert.ok(html.includes('<details class="lrs-history" id="lrs-sync-history">'));
  assert.ok(html.includes("<summary>Recent Sync Activity (2)</summary>"));
  assert.ok(html.includes('<ul class="lrs-history-list">'));
  assert.ok(html.includes("Grimmory"));
  assert.ok(html.includes("2 books, 5 new, 1 updated, 1 local edits kept, 2 deleted notes skipped"));
  assert.ok(html.includes("Bad &lt;Source&gt;"));
  assert.ok(html.includes("Error: Auth &lt;failed&gt;"));
  assert.ok(html.includes("lrs-history-item-error"));
  assert.ok(html.includes('id="lrs-full-resync-btn"'));
  assert.ok(
    html.includes('title="Re-checks every book from the start — already synced notes won\'t duplicate."')
  );
  assert.ok(html.includes("Full Resync"));
  assert.ok(html.includes('id="lrs-reset-tombstones-btn"'));
  assert.ok(
    html.includes(
      'title="Clears deleted-note memory so notes you deleted in Logseq can be re-imported on the next sync."'
    )
  );
  assert.ok(html.includes("Forget deleted notes"));

  const hiddenControlsHtml = ui.renderPanelHtml({
    remoteAdapters: [{ id: "grimmory", name: "Grimmory", configured: false }],
    hasCursor: true,
    skipDeletedEntries: false,
    syncHistory: []
  });
  assert.equal(hiddenControlsHtml.includes('id="lrs-sync-history"'), false);
  assert.equal(hiddenControlsHtml.includes('id="lrs-full-resync-btn"'), false);
  assert.equal(hiddenControlsHtml.includes('id="lrs-reset-tombstones-btn"'), false);
});

test("renders Preview Changes card with schema badges, optional property helper, totals, and demotes sync button", () => {
  const html = ui.renderPanelHtml({
    remoteAdapters: [{ id: "grimmory", name: "Grimmory", configured: true }],
    preview: {
      schemaReport: {
        isDbGraph: true,
        bookTag: "Book",
        matchedBookTag: true,
        matchedProperties: ["Author", "Year"],
        missingProperties: ["Citation"],
        quoteTagMatched: true,
        locationMatched: true,
        sourceMatched: true
      },
      syncedBooks: [
        { title: "Meditations", pageName: "Meditations", pageExists: false, added: 3, updated: 1, unchanged: 0, skippedLocalEdit: 0 }
      ]
    }
  });

  assert.ok(html.includes('id="lrs-preview-card"'));
  assert.ok(html.includes("Preview Changes"));
  assert.match(html, /id="lrs-preview-dismiss-btn"[^>]*aria-label="Dismiss preview"/);
  assert.ok(html.includes("#Book matched"));
  assert.ok(html.includes("Matched: Author, Year"));
  assert.ok(html.includes("#Quote"));
  assert.ok(html.includes("Location"));
  assert.ok(html.includes("Source"));
  assert.ok(html.includes("Extra book details skipped (not in your graph yet): Citation"));
  assert.ok(
    html.includes(
      "To fill these automatically, turn on 'Create missing metadata properties' under Settings → Logseq Property Mapping."
    )
  );
  assert.ok(html.includes("1 book · 3 new · 1 updated · 0 already synced"));
  assert.ok(html.includes("new page"));
  assert.ok(html.includes("3 new, 1 updated, 0 already synced"));
  assert.ok(html.includes('id="lrs-confirm-sync-btn"'));
  assert.ok(html.includes("Confirm &amp; Sync"));
  assert.match(html, /class="lrs-btn" id="lrs-sync-btn"/);
  assert.doesNotMatch(html, /lrs-btn-primary[^>]*id="lrs-sync-btn"/);
});

test("renders file-import preview with Confirm & Import, conflict/collision pills, and totals bar", () => {
  const html = ui.renderPanelHtml({
    remoteAdapters: [{ id: "grimmory", name: "Grimmory", configured: true }],
    preview: {
      sourceType: "file",
      adapterId: "libby",
      schemaReport: null,
      syncedBooks: [
        {
          title: "Dune",
          pageName: "Dune (Herbert)",
          pageExists: false,
          disambiguated: true,
          added: 4,
          updated: 0,
          unchanged: 2,
          skippedLocalEdit: 0
        },
        {
          title: "Focus",
          pageName: "Focus",
          pageExists: true,
          pageCollision: "concept-page",
          added: 1,
          updated: 2,
          unchanged: 1,
          skippedLocalEdit: 1
        }
      ]
    }
  });

  assert.ok(html.includes("Confirm &amp; Import"));
  assert.ok(html.includes("2 books · 5 new · 2 updated · 3 already synced · 1 local edits kept"));
  assert.ok(html.includes("Dune → Dune (Herbert)"));
  assert.ok(html.includes("renamed to avoid conflict"));
  assert.equal(html.includes("Focus → Focus"), false);
  assert.ok(html.includes("matches existing page"));
});

test("hides #lrs-confirm-sync-btn on 0-change preview and keeps #lrs-sync-btn primary", () => {
  const html = ui.renderPanelHtml({
    remoteAdapters: [{ id: "grimmory", name: "Grimmory", configured: true }],
    preview: {
      schemaReport: null,
      syncedBooks: [
        { title: "Dune", pageName: "Dune", pageExists: true, added: 0, updated: 0, unchanged: 5, skippedLocalEdit: 0 }
      ]
    }
  });

  assert.ok(html.includes('id="lrs-preview-card"'));
  assert.equal(html.includes('id="lrs-confirm-sync-btn"'), false);
  assert.ok(html.includes("Nothing new to sync."));
  assert.match(html, /class="lrs-btn lrs-btn-primary" id="lrs-sync-btn"/);
});

test("renders clickable Synced Books list with overflow count and expandable multi-error/multi-warning details", () => {
  const recentBooks = Array.from({ length: 10 }, (_, idx) => ({
    title: `Book ${idx + 1}`,
    pageName: `Book ${idx + 1}`,
    added: idx === 0 ? 2 : 0,
    updated: idx === 0 ? 1 : 0,
    unchanged: 5,
    skippedLocalEdit: 0
  }));
  const html = ui.renderPanelHtml({
    remoteAdapters: [{ id: "grimmory", name: "Grimmory", configured: true }],
    recentBooks,
    warnings: ["Notice 1", "Notice 2", "Notice 3"],
    errors: ["First error happened", "Second error happened"]
  });

  assert.ok(html.includes('class="lrs-book-item"'));
  assert.ok(html.includes("Showing 8 of 10"));
  assert.ok(html.includes('<details class="lrs-warnings" id="lrs-warnings">'));
  assert.ok(html.includes("3 notices — click to view details"));
  assert.ok(html.includes("<li>Notice 1</li>"));
  assert.ok(html.includes("<li>Notice 3</li>"));

  assert.ok(html.includes('<details class="lrs-errors" id="lrs-errors" role="alert">'));
  assert.ok(html.includes("2 errors — click to view details"));
  assert.ok(html.includes("<li>First error happened</li>"));
  assert.ok(html.includes("<li>Second error happened</li>"));
});

test("renders spinner and #lrs-status-text when busy is true, omits Cancel and spinner when idle", () => {
  const busyHtml = ui.renderPanelHtml({
    busy: true,
    statusText: "Syncing highlights…",
    remoteAdapters: [{ id: "grimmory", name: "Grimmory", configured: true }]
  });
  assert.ok(busyHtml.includes('id="lrs-cancel-btn"'));
  assert.ok(busyHtml.includes('class="lrs-spinner"'));
  assert.ok(busyHtml.includes('<span id="lrs-status-text">Syncing highlights…</span>'));

  const idleHtml = ui.renderPanelHtml({
    busy: false,
    remoteAdapters: [{ id: "grimmory", name: "Grimmory", configured: true }]
  });
  assert.equal(idleHtml.includes('id="lrs-cancel-btn"'), false);
  assert.equal(idleHtml.includes('class="lrs-spinner"'), false);
  assert.ok(idleHtml.includes('<span id="lrs-status-text">Ready to sync.</span>'));
});

test("renders accessible dialog, Quick Sign-In form, error alert, generic placeholder, and plaintext note", () => {
  const drawerHtml = ui.renderPanelHtml({
    remoteAdapters: [{ id: "grimmory", name: "Grimmory", configured: true }],
    showQuickSetup: true,
    quickSetupValues: { url: "books.example.com", username: "reader" },
    quickSetupError: "Invalid credentials",
    hasSavedPassword: true
  });

  assert.match(drawerHtml, /id="lrs-panel"[^>]*role="dialog"[^>]*aria-modal="true"[^>]*aria-labelledby="lrs-title"/);
  assert.ok(drawerHtml.includes('<h2 class="lrs-title" id="lrs-title">Reading Sync</h2>'));
  assert.match(drawerHtml, /<form id="lrs-setup-form"[^>]*novalidate>/);
  assert.match(drawerHtml, /<input[^>]*type="text"[^>]*inputmode="url"[^>]*id="lrs-setup-url"/);
  assert.doesNotMatch(drawerHtml, /<input[^>]*type="url"[^>]*id="lrs-setup-url"/);
  assert.ok(drawerHtml.includes('placeholder="Your web login"'));
  assert.equal(drawerHtml.includes("OPDS"), false);
  assert.match(drawerHtml, /<button[^>]*type="submit"[^>]*id="lrs-setup-save-btn"/);
  assert.match(drawerHtml, /id="lrs-setup-error"[^>]*role="alert"/);
  assert.ok(drawerHtml.includes("Saved unencrypted on this computer in Logseq&#39;s plugin settings."));
  assert.ok(drawerHtml.includes("Update Login"));
  assert.equal((drawerHtml.match(/id="lrs-open-setup-btn"/g) || []).length, 1);

  const singleErrorHtml = ui.renderPanelHtml({
    remoteAdapters: [{ id: "grimmory", name: "Grimmory", configured: true }],
    errors: ["Network timeout"]
  });
  assert.match(singleErrorHtml, /id="lrs-errors"[^>]*role="alert"/);
});

test("Quick Sign-In drawer consumes state.quickSetup descriptor and prefers adapter with quickSetup", () => {
  const calloutHtml = ui.renderPanelHtml({
    remoteAdapters: [
      { id: "other", name: "Other Server", configured: false },
      { id: "custom", name: "Custom Library", configured: false, quickSetup: { title: "Custom Sign-In" } }
    ]
  });
  assert.ok(calloutHtml.includes("Set Up Custom Library"));

  const drawerHtml = ui.renderPanelHtml({
    remoteAdapters: [{ id: "custom", name: "Custom Library", configured: false }],
    showQuickSetup: true,
    hasSavedPassword: false,
    quickSetup: {
      title: "Connect Custom Library",
      urlPlaceholder: "https://library.example.org",
      usernamePlaceholder: "reader@example.org",
      passwordPlaceholder: "Library password",
      note: "Stored locally in Logseq settings only."
    }
  });
  assert.ok(drawerHtml.includes('aria-label="Connect Custom Library"'));
  assert.ok(drawerHtml.includes('<div class="lrs-drawer-title">Connect Custom Library</div>'));
  assert.ok(drawerHtml.includes('placeholder="https://library.example.org"'));
  assert.ok(drawerHtml.includes('placeholder="reader@example.org"'));
  assert.ok(drawerHtml.includes('placeholder="Library password"'));
  assert.ok(drawerHtml.includes('<div class="lrs-drawer-note">Stored locally in Logseq settings only.</div>'));

  const savedPwdHtml = ui.renderPanelHtml({
    remoteAdapters: [{ id: "custom", name: "Custom Library", configured: true }],
    showQuickSetup: true,
    hasSavedPassword: true,
    quickSetup: {
      passwordPlaceholder: "Should not override saved password hint"
    }
  });
  assert.ok(savedPwdHtml.includes('placeholder="Leave blank to keep saved password"'));
  assert.equal(savedPwdHtml.includes("Should not override saved password hint"), false);
});

test("Preview schema badges use configured quoteTagName, locationPropertyName, and sourcePropertyName", () => {
  const html = ui.renderPanelHtml({
    remoteAdapters: [{ id: "grimmory", name: "Grimmory", configured: true }],
    preview: {
      schemaReport: {
        isDbGraph: true,
        quoteTagMatched: true,
        quoteTagName: "Highlight",
        locationMatched: true,
        locationPropertyName: "PageRef",
        sourceMatched: true,
        sourcePropertyName: "Origin"
      },
      syncedBooks: []
    }
  });
  assert.ok(html.includes(">#Highlight</span>"));
  assert.ok(html.includes(">PageRef</span>"));
  assert.ok(html.includes(">Origin</span>"));
});

test("iframe styles set color-scheme, explicit hover tokens, focus-visible, sr-only, and reduced motion", () => {
  const css = ui.getIframeStyles();
  assert.ok(css.includes("color-scheme: dark;"));
  assert.ok(css.includes("color-scheme: light;"));
  assert.ok(css.includes("--lrs-btn-hover-bg: #e5e7eb;"));
  assert.ok(css.includes("--lrs-btn-primary-hover-bg: #1d4ed8;"));
  assert.ok(css.includes("--lrs-surface-hover:"));
  assert.equal(css.includes("filter: brightness("), false);
  assert.ok(css.includes(":focus-visible"));
  assert.ok(css.includes(".lrs-sr-only"));
  assert.ok(css.includes("prefers-reduced-motion: reduce"));
  assert.ok(css.includes("word-break: break-word"));
  assert.ok(css.includes(".lrs-select"));
  assert.ok(css.includes(".lrs-preview-row-top"));
  assert.ok(css.includes(".lrs-preview-checkbox"));
  assert.ok(css.includes(".lrs-preview-ignore-btn"));
  assert.ok(css.includes(".lrs-ignored-row"));
  assert.ok(css.includes(".lrs-link-btn"));
  assert.ok(css.includes(".lrs-history"));
  assert.ok(css.includes(".lrs-history-list"));
  assert.ok(css.includes("max-height: 140px;"));
  assert.ok(css.includes(".lrs-history-item"));
  assert.ok(css.includes("select:focus-visible"));
  assert.ok(css.includes('input[type="checkbox"]:focus-visible'));
  assert.ok(css.includes(".lrs-preview-ignore-btn:focus-visible"));
  assert.ok(css.includes(".lrs-link-btn:focus-visible"));
});

test("omits graph badge in Preview card when schemaReport is null", () => {
  const html = ui.renderPanelHtml({
    remoteAdapters: [{ id: "grimmory", name: "Grimmory", configured: true }],
    preview: {
      schemaReport: null,
      syncedBooks: [],
      emptyHint: "No highlights found in this export."
    }
  });

  assert.ok(html.includes('id="lrs-preview-card"'));
  assert.equal(html.includes("Markdown graph"), false);
  assert.equal(html.includes('class="lrs-badges"'), false);
  assert.ok(html.includes("No highlights found in this export."));
});

test("dist/index.html smoke check exists and has zero node_modules references", () => {
  const distHtmlPath = path.join(ROOT, "dist", "index.html");
  assert.equal(fs.existsSync(distHtmlPath), true, "dist/index.html should exist after npm run build");
  const content = fs.readFileSync(distHtmlPath, "utf8");
  assert.equal(content.includes("node_modules/"), false, "dist/index.html must not reference node_modules/");
  assert.ok(content.includes("./vendor/lsplugin.user.js"));
});
