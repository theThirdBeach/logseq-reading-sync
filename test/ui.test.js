import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ui from "../src/ui.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

test("XSS escaping protects titles, server cards, setup fields, sample notes, errors, and guides", () => {
  const payload = `<script>alert("xss")</script>'<img src=x onerror=alert(1)>`;
  const escaped = ui.escapeHtml(payload);
  assert.equal(escaped.includes("<script>"), false);
  assert.equal(escaped.includes("<img"), false);
  assert.equal(escaped.includes("&lt;script&gt;"), true);
  assert.equal(escaped.includes("&quot;xss&quot;"), true);
  assert.equal(escaped.includes("&#39;"), true);

  const html = ui.renderPanelHtml({
    activeTab: "server",
    autoSyncNotice: payload,
    remoteAdapters: [
      {
        id: "evil-server",
        name: payload,
        configured: true,
        connectionLabel: payload,
        authStatusLabel: payload,
        shortDescription: payload
      },
      {
        id: "evil-unconnected",
        name: payload,
        configured: false,
        shortDescription: payload
      }
    ],
    fileAdapters: [
      {
        id: "evil-file",
        name: payload,
        fileAccept: ".json",
        exportGuide: payload
      }
    ],
    showQuickSetup: true,
    keepSignedIn: true,
    quickSetup: {
      title: payload,
      trustNote: payload,
      fields: [
        {
          id: "host",
          label: payload,
          placeholder: payload,
          helpText: payload
        }
      ]
    },
    quickSetupValues: { host: payload },
    quickSetupError: payload,
    recentBooks: [{ title: payload, pageName: payload, added: 1, updated: 0 }],
    errors: [payload],
    warnings: [payload],
    lastSummary: payload
  });

  assert.equal(html.includes("<script>"), false);
  assert.equal(html.includes("<img src=x"), false);
  assert.ok(html.includes("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;"));

  const previewHtml = ui.renderPanelHtml({
    preview: {
      sourceLabel: payload,
      graphName: payload,
      schemaReport: {
        isDbGraph: true,
        bookTag: payload,
        matchedBookTag: true,
        matchedProperties: [payload]
      },
      sampleNotes: [
        {
          bookTitle: payload,
          isNewPage: true,
          parentText: payload,
          childText: payload
        }
      ],
      syncedBooks: [
        {
          externalBookId: "b1",
          title: payload,
          pageName: payload,
          added: 1,
          updated: 0,
          unchanged: 0
        }
      ]
    }
  });

  assert.equal(previewHtml.includes("<script>"), false);
  assert.equal(previewHtml.includes("<img src=x"), false);
  assert.ok(previewHtml.includes("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;"));
});

test("two-tab segmented control defaults to files when no remote configured and server when configured", () => {
  const unconfiguredHtml = ui.renderPanelHtml({
    remoteAdapters: [{ id: "srv-a", name: "Server A", configured: false }],
    fileAdapters: [{ id: "kindle", name: "Kindle", fileAccept: ".txt" }]
  });

  assert.ok(unconfiguredHtml.includes('role="tablist"'));
  assert.match(
    unconfiguredHtml,
    /id="lrs-tab-files"[^>]*data-tab="files"[^>]*role="tab"[^>]*aria-selected="true"[^>]*aria-controls="lrs-tabpanel-files"/
  );
  assert.match(
    unconfiguredHtml,
    /id="lrs-tab-server"[^>]*data-tab="server"[^>]*role="tab"[^>]*aria-selected="false"[^>]*aria-controls="lrs-tabpanel-server"/
  );
  assert.ok(unconfiguredHtml.includes("Import Files"));
  assert.ok(unconfiguredHtml.includes("Offline · No login"));
  assert.ok(unconfiguredHtml.includes("Library Server"));
  assert.ok(unconfiguredHtml.includes("Auto-sync · Sign-in"));
  assert.equal(unconfiguredHtml.includes('class="lrs-tab-dot"'), false);
  assert.match(unconfiguredHtml, /id="lrs-tabpanel-files"[^>]*role="tabpanel"(?![^>]*\bhidden\b)/);
  assert.match(unconfiguredHtml, /id="lrs-tabpanel-server"[^>]*role="tabpanel"[^>]*hidden/);

  const configuredHtml = ui.renderPanelHtml({
    remoteAdapters: [{ id: "srv-a", name: "Server A", configured: true }],
    fileAdapters: [{ id: "kindle", name: "Kindle", fileAccept: ".txt" }]
  });

  assert.match(
    configuredHtml,
    /id="lrs-tab-files"[^>]*aria-selected="false"/
  );
  assert.match(
    configuredHtml,
    /id="lrs-tab-server"[^>]*aria-selected="true"/
  );
  assert.ok(configuredHtml.includes('class="lrs-tab-dot"'));
  assert.match(configuredHtml, /id="lrs-tabpanel-files"[^>]*role="tabpanel"[^>]*hidden/);
  assert.match(configuredHtml, /id="lrs-tabpanel-server"[^>]*role="tabpanel"(?![^>]*\bhidden\b)/);

  const forcedFilesHtml = ui.renderPanelHtml({
    activeTab: "files",
    remoteAdapters: [{ id: "srv-a", name: "Server A", configured: true }],
    fileAdapters: [{ id: "kindle", name: "Kindle", fileAccept: ".txt" }]
  });
  assert.match(forcedFilesHtml, /id="lrs-tab-files"[^>]*aria-selected="true"/);
  assert.match(forcedFilesHtml, /id="lrs-tabpanel-files"[^>]*role="tabpanel"(?![^>]*\bhidden\b)/);
  assert.match(forcedFilesHtml, /id="lrs-tabpanel-server"[^>]*role="tabpanel"[^>]*hidden/);
});

test("Import Files tab panel renders intro, selector, file/folder buttons, dropzone, guide, and hidden inputs", () => {
  const html = ui.renderPanelHtml({
    activeTab: "files",
    dropzoneActive: true,
    fileAdapters: [
      {
        id: "libby",
        name: "Libby (Reading Journey)",
        fileAccept: ".json,.csv",
        exportGuide: "In Libby: Shelf -> Export JSON."
      },
      {
        id: "koreader",
        name: "KOReader",
        fileAccept: ".lua,.sdr",
        exportGuide: "Select your KOReader sidecar file."
      }
    ]
  });

  assert.ok(
    html.includes("Import highlights from files or folders on this computer. No server or login needed.")
  );
  assert.equal(html.includes("Grimmory"), false);
  assert.ok(
    html.includes('<label class="lrs-field-label" for="lrs-file-source-select">Choose your e-reader or app</label>')
  );
  assert.ok(html.includes('<option value="auto" selected>Auto-detect (all supported readers)</option>'));
  assert.ok(html.includes('<option value="libby">Libby (Reading Journey)</option>'));
  assert.ok(html.includes('<option value="koreader">KOReader</option>'));
  assert.ok(html.includes('id="lrs-import-file-btn"'));
  assert.ok(html.includes("Choose File(s) to Preview…"));
  assert.ok(html.includes('id="lrs-import-folder-btn"'));
  assert.ok(html.includes("Choose Folder…"));
  assert.match(html, /class="lrs-dropzone lrs-dropzone-active" id="lrs-dropzone"/);
  assert.ok(html.includes("Or drop highlight files or a folder here"));
  assert.ok(
    html.includes("Auto-detects files from Libby and KOReader. Pick files or a folder to preview.")
  );
  assert.match(
    html,
    /id="lrs-file-input-unified"[^>]*accept="\.json,\.csv,\.lua,\.sdr"[^>]*multiple[^>]*hidden/
  );
  assert.match(
    html,
    /id="lrs-folder-input-unified"[^>]*webkitdirectory[^>]*multiple[^>]*hidden/
  );

  // Hidden inputs stay outside hidden tabpanels even when Library Server tab is active
  const serverTabHtml = ui.renderPanelHtml({
    activeTab: "server",
    remoteAdapters: [{ id: "srv-a", name: "Server A", configured: true }],
    fileAdapters: [{ id: "kindle", name: "Kindle", fileAccept: ".txt" }]
  });
  const afterFooterIdx = serverTabHtml.indexOf('<div class="lrs-footer">');
  const fileInputIdx = serverTabHtml.indexOf('id="lrs-file-input-unified"');
  const folderInputIdx = serverTabHtml.indexOf('id="lrs-folder-input-unified"');
  assert.ok(fileInputIdx > afterFooterIdx);
  assert.ok(folderInputIdx > afterFooterIdx);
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
  assert.ok(selectedHtml.includes("Select your KOReader sidecar file."));
  assert.match(selectedHtml, /id="lrs-file-input-unified"[^>]*accept="\.lua,\.sdr"[^>]*multiple/);

  const unknownHtml = ui.renderPanelHtml({
    fileAdapters,
    selectedFileSource: "nonexistent"
  });
  assert.ok(unknownHtml.includes('<option value="auto" selected>Auto-detect (all supported readers)</option>'));
  assert.match(unknownHtml, /id="lrs-file-input-unified"[^>]*accept="\.json,\.csv,\.lua,\.sdr"/);
});

test("formatAutoImportGuide formats natural reader list cleanly", () => {
  const guide = ui.formatAutoImportGuide([
    { id: "kindle", name: "Kindle" },
    { id: "koreader", name: "KOReader" },
    { id: "kobo", name: "Kobo" },
    { id: "readest", name: "Readest" },
    { id: "moonplus", name: "Moon+ Reader" },
    { id: "libby", name: "Libby (Reading Journey)" },
    { id: "csv", name: "CSV / Universal Export" }
  ]);
  assert.equal(
    guide,
    "Auto-detects files from Kindle, KOReader, Kobo, Readest, Moon+ Reader, Libby, and CSV spreadsheets. Pick files or a folder to preview."
  );
});

test("Library Server tab renders auto-sync pill, multi-server cards, expired warning, and connect picker", () => {
  const html = ui.renderPanelHtml({
    activeTab: "server",
    autoSyncNotice: "Background auto-sync is on (every 30 min)",
    selectedServerId: "readwise",
    remoteAdapters: [
      {
        id: "alpha",
        name: "Alpha Library",
        configured: true,
        connectionLabel: "alpha.example.com",
        authStatusLabel: "Session saved locally",
        hasCursor: true,
        sessionExpired: false
      },
      {
        id: "beta",
        name: "Beta Server",
        configured: true,
        connectionLabel: "beta.example.org",
        authStatusLabel: "Session only",
        hasCursor: false,
        sessionExpired: true
      },
      {
        id: "gamma",
        name: "Gamma Cloud",
        configured: false,
        shortDescription: "Sync highlights from Gamma."
      },
      {
        id: "readwise",
        name: "Readwise",
        configured: false,
        shortDescription: "Connect using your API token."
      }
    ]
  });

  assert.ok(html.includes('<div class="lrs-autosync-pill">Background auto-sync is on (every 30 min)</div>'));
  assert.ok(html.includes('data-server-card-id="alpha"'));
  assert.ok(html.includes("alpha.example.com"));
  assert.ok(html.includes("Session saved locally"));
  assert.ok(html.includes('data-remote-sync-id="alpha"'));
  assert.ok(html.includes("Sync Alpha Library Now"));
  assert.ok(html.includes('data-remote-preview-id="alpha"'));
  assert.ok(html.includes('data-remote-test-id="alpha"'));
  assert.ok(html.includes('data-setup-adapter-id="alpha"'));
  assert.ok(html.includes('data-signout-adapter-id="alpha"'));
  assert.ok(html.includes('data-full-resync-id="alpha"'));
  assert.ok(
    html.includes('title="Re-checks every book from the start — already synced notes won\'t duplicate."')
  );

  // Expired session card
  assert.ok(html.includes('data-server-card-id="beta"'));
  assert.ok(html.includes("lrs-status-dot-warn"));
  assert.ok(html.includes("Session expired — sign in again to continue syncing."));
  assert.match(html, /data-setup-adapter-id="beta"[^>]*>Sign In Again</);
  assert.equal(html.includes('data-full-resync-id="beta"'), false);

  // Connect another server card
  assert.ok(html.includes("Add another server"));
  assert.ok(html.includes('<label class="lrs-field-label" for="lrs-server-picker">Choose a library server</label>'));
  assert.ok(html.includes('<option value="readwise" selected>Readwise</option>'));
  assert.ok(html.includes('<div class="lrs-helper" id="lrs-server-picker-desc">Connect using your API token.</div>'));
  assert.match(html, /id="lrs-open-setup-btn"[^>]*data-setup-adapter-id="readwise"[^>]*>Connect Readwise</);

  // When all servers are connected, connect card is omitted
  const allConnectedHtml = ui.renderPanelHtml({
    remoteAdapters: [
      { id: "alpha", name: "Alpha", configured: true }
    ]
  });
  assert.equal(allConnectedHtml.includes('id="lrs-connect-card"'), false);
});

test("dynamic Sign-In drawer renders custom fields, never pre-fills secrets, and toggles trust note", () => {
  const uncheckedHtml = ui.renderPanelHtml({
    remoteAdapters: [{ id: "tok", name: "Token Server", configured: false }],
    showQuickSetup: true,
    hasSavedSession: true,
    keepSignedIn: false,
    quickSetupValues: {
      url: "https://lib.example.org",
      apiToken: "SHOULD-NOT-APPEAR"
    },
    quickSetupError: "Invalid token",
    quickSetup: {
      title: "Connect Token Server",
      trustNote: "Your session token is stored locally in Logseq settings.",
      fields: [
        {
          id: "url",
          label: "Server URL",
          type: "url",
          placeholder: "https://lib.example.org",
          helpText: "Include https://"
        },
        {
          id: "apiToken",
          label: "API Token",
          type: "password",
          secret: true,
          placeholder: "Paste token",
          helpText: "Find this in your account page."
        }
      ]
    }
  });

  assert.match(uncheckedHtml, /<form id="lrs-setup-form"[^>]*novalidate>/);
  assert.match(
    uncheckedHtml,
    /id="lrs-setup-field-url"[^>]*data-setup-field="url"[^>]*value="https:\/\/lib\.example\.org"/
  );
  assert.match(uncheckedHtml, /type="text"[^>]*inputmode="url"[^>]*id="lrs-setup-field-url"/);
  assert.ok(uncheckedHtml.includes("Include https://"));
  assert.match(
    uncheckedHtml,
    /type="password"[^>]*id="lrs-setup-field-apiToken"[^>]*data-setup-field="apiToken"[^>]*value=""/
  );
  assert.equal(uncheckedHtml.includes("SHOULD-NOT-APPEAR"), false);
  assert.ok(uncheckedHtml.includes("Find this in your account page."));
  assert.match(uncheckedHtml, /class="lrs-checkbox"[^>]*id="lrs-setup-keep-signed-in"(?![^>]*checked)/);
  assert.equal(
    /class="lrs-preview-checkbox"[^>]*id="lrs-setup-keep-signed-in"/.test(uncheckedHtml),
    false
  );
  assert.ok(uncheckedHtml.includes("Keep me signed in on this computer"));
  assert.ok(
    uncheckedHtml.includes(
      "Session-only: nothing is saved to disk. You&#39;ll sign in again after restarting Logseq."
    )
  );
  assert.equal(
    uncheckedHtml.includes("Your session token is stored locally in Logseq settings."),
    false
  );
  assert.match(uncheckedHtml, /id="lrs-setup-error"[^>]*role="alert"/);
  assert.ok(uncheckedHtml.includes("Sign In &amp; Test"));
  assert.ok(uncheckedHtml.includes('id="lrs-setup-cancel-btn"'));

  const checkedHtml = ui.renderPanelHtml({
    remoteAdapters: [{ id: "tok", name: "Token Server", configured: false }],
    showQuickSetup: true,
    quickSetupKeepSignedIn: true,
    quickSetup: {
      title: "Connect Token Server",
      trustNote: "Your session token is stored locally in Logseq settings."
    }
  });
  assert.match(checkedHtml, /class="lrs-checkbox"[^>]*id="lrs-setup-keep-signed-in"[^>]*checked/);
  assert.ok(
    checkedHtml.includes("Your session token is stored locally in Logseq settings.")
  );
  // Fallback fields rendered when quickSetup.fields omitted
  assert.ok(checkedHtml.includes('id="lrs-setup-field-url"'));
  assert.ok(checkedHtml.includes('id="lrs-setup-field-username"'));
  assert.ok(checkedHtml.includes('id="lrs-setup-field-password"'));

  // Default trust note (when quickSetup.trustNote/note omitted) and defaultKeepSignedIn fallback
  const defaultPersistHtml = ui.renderPanelHtml({
    remoteAdapters: [{ id: "tok", name: "Token Server", configured: false }],
    showQuickSetup: true,
    quickSetup: { title: "Connect Token Server" }
  });
  assert.match(defaultPersistHtml, /id="lrs-setup-keep-signed-in"[^>]*checked/);
  assert.ok(
    defaultPersistHtml.includes(
      "Your credentials are never written to Logseq Settings. Session tokens are stored locally in plain browser storage (localStorage) in Logseq&#39;s profile on this computer (outside your synced graph folder)."
    )
  );
  assert.equal(defaultPersistHtml.includes("Logseq's plugin settings"), false);

  const defaultSessionOnlyHtml = ui.renderPanelHtml({
    remoteAdapters: [{ id: "tok", name: "Token Server", configured: false }],
    showQuickSetup: true,
    quickSetup: { title: "Connect Token Server", defaultKeepSignedIn: false }
  });
  assert.match(defaultSessionOnlyHtml, /id="lrs-setup-keep-signed-in"(?![^>]*checked)/);
  assert.ok(
    defaultSessionOnlyHtml.includes(
      "Session-only: nothing is saved to disk. You&#39;ll sign in again after restarting Logseq."
    )
  );

  // quickSetupKeepSignedIn takes precedence over legacy keepSignedIn
  const precedenceHtml = ui.renderPanelHtml({
    remoteAdapters: [{ id: "tok", name: "Token Server", configured: false }],
    showQuickSetup: true,
    quickSetupKeepSignedIn: false,
    keepSignedIn: true,
    quickSetup: { title: "Connect Token Server" }
  });
  assert.match(precedenceHtml, /id="lrs-setup-keep-signed-in"(?![^>]*checked)/);

  const busyHtml = ui.renderPanelHtml({
    remoteAdapters: [{ id: "tok", name: "Token Server", configured: false }],
    showQuickSetup: true,
    busy: true
  });
  assert.ok(busyHtml.includes("Testing…"));
});

test("hardened Preview card hides tabs, both tab panels, and sign-in drawer", () => {
  const html = ui.renderPanelHtml({
    activeTab: "server",
    showQuickSetup: true,
    remoteAdapters: [{ id: "alpha", name: "Alpha", configured: true }],
    fileAdapters: [{ id: "kindle", name: "Kindle", fileAccept: ".txt" }],
    preview: {
      sourceType: "remote",
      sourceLabel: "Alpha Library",
      graphName: "Reading Notes",
      schemaReport: {
        isDbGraph: true,
        bookTag: "Book",
        matchedBookTag: true,
        matchedProperties: ["Author", "Year"],
        missingProperties: [],
        quoteTagMatched: true,
        quoteTagName: "Highlight",
        locationMatched: true,
        locationPropertyName: "PageRef",
        sourceMatched: true,
        sourcePropertyName: "Origin"
      },
      sampleNotes: [
        {
          bookTitle: "Dune",
          pageName: "Dune (Herbert)",
          isNewBook: true,
          parentText: "Fear is the mind-killer.",
          childText: "Page 12"
        },
        {
          bookTitle: "Focus",
          isUpdate: true,
          parentText: "Attention is finite.",
          childText: "Ch. 2"
        },
        { bookTitle: "Notes", parentText: "Third sample." },
        { bookTitle: "Overflow", parentText: "Should not appear (cap 3)." }
      ],
      syncedBooks: [
        {
          externalBookId: "b1",
          title: "Dune",
          pageName: "Dune",
          pageExists: false,
          selected: true,
          added: 10,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 2
        },
        {
          externalBookId: "b2",
          title: "Focus",
          pageName: "Focus",
          pageExists: false,
          selected: true,
          added: 4,
          updated: 0,
          unchanged: 1,
          skippedLocalEdit: 1
        }
      ]
    }
  });

  // Competing controls hidden
  assert.equal(html.includes('role="tablist"'), false);
  assert.equal(html.includes('id="lrs-tabpanel-files"'), false);
  assert.equal(html.includes('id="lrs-tabpanel-server"'), false);
  assert.equal(html.includes('id="lrs-setup-drawer"'), false);
  assert.equal(html.includes('data-remote-sync-id="alpha"'), false);

  // Hidden file inputs remain available for command palette triggers
  assert.ok(html.includes('id="lrs-file-input-unified"'));
  assert.ok(html.includes('id="lrs-folder-input-unified"'));

  // Banner, context, future-tense impact summary
  assert.ok(html.includes('id="lrs-preview-card"'));
  assert.ok(html.includes("Preview Only — Nothing has been written to Logseq yet"));
  assert.ok(html.includes("Source: Alpha Library · Graph: Reading Notes"));
  assert.ok(
    html.includes("Will create 2 new book pages and add 14 notes (3 local edits stay untouched).")
  );

  // Clean schema collapsed into <details>
  assert.match(html, /<details class="lrs-schema-details">(?![^>]*\bopen\b)/);
  assert.ok(html.includes("Book &amp; quote tags ready (#Book, 2 props, #Highlight, PageRef, Origin)"));
  assert.ok(html.includes(">#Highlight</span>"));
  assert.ok(html.includes(">PageRef</span>"));
  assert.ok(html.includes(">Origin</span>"));

  // Sample notes (capped at 3)
  assert.ok(html.includes('id="lrs-preview-samples"'));
  assert.ok(html.includes("Dune → Dune (Herbert)"));
  assert.ok(html.includes('<span class="lrs-pill lrs-pill-new">new page</span>'));
  assert.ok(html.includes('<span class="lrs-pill lrs-pill-muted">updated</span>'));
  assert.ok(html.includes("Fear is the mind-killer."));
  assert.ok(html.includes("Attention is finite."));
  assert.ok(html.includes("Third sample."));
  assert.equal(html.includes("Should not appear (cap 3)."), false);

  // Select all toggle uses dedicated .lrs-checkbox (not .lrs-preview-checkbox)
  assert.match(html, /class="lrs-checkbox"[^>]*id="lrs-preview-select-all"[^>]*checked/);
  assert.equal(
    /class="lrs-preview-checkbox"[^>]*id="lrs-preview-select-all"/.test(html),
    false
  );
  assert.equal((html.match(/class="lrs-preview-checkbox"/g) || []).length, 2);
  assert.ok(html.includes("Select all (2 of 2)"));

  // Binary footer buttons
  assert.match(
    html,
    /id="lrs-preview-dismiss-btn"[^>]*aria-label="Discard preview"[^>]*>Discard Preview</
  );
  assert.match(html, /id="lrs-confirm-sync-btn"[^>]*>Sync 14 Notes \(2 Books\)</);
});

test("Preview card shows missing property badges prominently, file Import verb, and conflict pills", () => {
  const html = ui.renderPanelHtml({
    preview: {
      sourceType: "file",
      sourceLabel: "Kindle My Clippings",
      schemaReport: {
        isDbGraph: true,
        bookTag: "Book",
        matchedBookTag: false,
        matchedProperties: ["Author"],
        missingProperties: ["Citation"]
      },
      syncedBooks: [
        {
          externalBookId: "f1",
          title: "Dune",
          pageName: "Dune (Herbert)",
          pageExists: false,
          disambiguated: true,
          selected: true,
          added: 1,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0,
          skippedDeleted: 2
        },
        {
          externalBookId: "f2",
          title: "Focus",
          pageName: "Focus",
          pageExists: true,
          pageCollision: "concept-page",
          selected: false,
          added: 5,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0
        }
      ]
    }
  });

  // Not collapsed because missingProperties > 0 and bookTag unmatched
  assert.equal(html.includes('class="lrs-schema-details"'), false);
  assert.ok(html.includes("#Book will be created"));
  assert.ok(html.includes("Extra book details skipped (not in your graph yet): Citation"));
  assert.ok(
    html.includes(
      "To fill these automatically, turn on 'Create missing metadata properties' under Settings → Logseq Property Mapping."
    )
  );
  assert.ok(html.includes("Dune → Dune (Herbert)"));
  assert.ok(html.includes("renamed to avoid conflict"));
  assert.ok(html.includes("matches existing page"));
  assert.ok(html.includes("2 deleted notes skipped"));
  assert.match(html, /id="lrs-confirm-sync-btn"[^>]*>Import 1 Note \(1 Book\)</);
  assert.match(html, /id="lrs-preview-select-all"(?![^>]*checked)/);
  assert.ok(html.includes("Select all (1 of 2)"));
});

test("Preview card hides primary accept button when 0 actionable notes are selected", () => {
  const html = ui.renderPanelHtml({
    preview: {
      sourceType: "remote",
      schemaReport: null,
      emptyHint: "No highlights found in this export.",
      syncedBooks: [
        {
          externalBookId: "b1",
          title: "Unchecked With Changes",
          selected: false,
          added: 4,
          updated: 1,
          unchanged: 0
        }
      ]
    }
  });

  assert.equal(html.includes('id="lrs-confirm-sync-btn"'), false);
  assert.ok(html.includes('id="lrs-preview-dismiss-btn"'));
  assert.ok(html.includes("Select at least one book with changes to preview what will be written."));
  assert.equal(html.includes("Markdown graph"), false);
});

test("formatPreviewImpactSummary handles singular, plural, updates, and empty states", () => {
  assert.equal(
    ui.formatPreviewImpactSummary({
      syncedBooks: [
        { pageExists: false, added: 1, updated: 0, skippedLocalEdit: 1 }
      ]
    }),
    "Will create 1 new book page and add 1 note (1 local edit stays untouched)."
  );
  assert.equal(
    ui.formatPreviewImpactSummary({
      syncedBooks: [
        { pageExists: true, added: 3, updated: 2, skippedDeleted: 1 }
      ]
    }),
    "Will add 3 notes and update 2 notes (1 deleted note skipped)."
  );
  assert.equal(
    ui.formatPreviewImpactSummary({
      syncedBooks: [],
      emptyHint: "Nothing new here."
    }),
    "Nothing new here."
  );
});

test("shared elements remain intact: status spinner, warnings, errors, ignored books, recent books, history, reset tombstones", () => {
  const recentBooks = Array.from({ length: 10 }, (_, idx) => ({
    title: `Book ${idx + 1}`,
    pageName: `Book ${idx + 1}`,
    added: idx === 0 ? 2 : 0,
    updated: idx === 0 ? 1 : 0,
    unchanged: 5
  }));
  const html = ui.renderPanelHtml({
    busy: true,
    statusText: "Syncing highlights…",
    skipDeletedEntries: true,
    ignoredBooks: [{ id: "ign-1", title: "Skipped" }],
    recentBooks,
    warnings: ["Notice 1", "Notice 2", "Notice 3"],
    errors: ["First error", "Second error"],
    syncHistory: [
      {
        timestamp: "2026-05-01T14:30:00Z",
        source: "Alpha",
        bookCount: 2,
        added: 5,
        updated: 1,
        unchanged: 3,
        skippedLocalEdit: 1,
        skippedDeleted: 2,
        ok: true
      }
    ]
  });

  assert.ok(html.includes('id="lrs-cancel-btn"'));
  assert.ok(html.includes('class="lrs-spinner"'));
  assert.ok(html.includes('<span id="lrs-status-text">Syncing highlights…</span>'));
  assert.ok(html.includes('id="lrs-warnings"'));
  assert.ok(html.includes('id="lrs-errors"'));
  assert.ok(html.includes('id="lrs-ignored-books"'));
  assert.ok(html.includes('id="lrs-clear-ignored-btn"'));
  assert.ok(html.includes('id="lrs-recent-books"'));
  assert.ok(html.includes("Showing 8 of 10"));
  assert.ok(html.includes('id="lrs-sync-history"'));
  assert.ok(html.includes("Recent Sync Activity (1)"));
  assert.ok(html.includes('id="lrs-reset-tombstones-btn"'));
  assert.ok(html.includes("Forget deleted notes"));
  assert.ok(html.includes('id="lrs-settings-btn"'));
  assert.match(html, /id="lrs-panel"[^>]*role="dialog"[^>]*aria-modal="true"[^>]*aria-labelledby="lrs-title"/);
});

test("iframe styles include tokens for tabs, server cards, dropzone, preview banner, samples, focus-visible, and reduced motion", () => {
  const css = ui.getIframeStyles();
  assert.ok(css.includes("color-scheme: dark;"));
  assert.ok(css.includes("color-scheme: light;"));
  assert.ok(css.includes(".lrs-tabs"));
  assert.ok(css.includes(".lrs-tab-active"));
  assert.ok(css.includes(".lrs-tab-dot"));
  assert.ok(css.includes(".lrs-server-card"));
  assert.ok(css.includes(".lrs-autosync-pill"));
  assert.ok(css.includes(".lrs-dropzone"));
  assert.ok(css.includes(".lrs-dropzone-active"));
  assert.ok(css.includes(".lrs-preview-banner"));
  assert.ok(css.includes(".lrs-sample-card"));
  assert.ok(css.includes(".lrs-preview-footer"));
  assert.ok(css.includes(".lrs-schema-details"));
  assert.ok(css.includes(".lrs-tab:focus-visible"));
  assert.ok(css.includes("select:focus-visible"));
  assert.ok(css.includes("input:focus-visible"));
  assert.ok(css.includes("prefers-reduced-motion: reduce"));
  assert.equal(css.includes("filter: brightness("), false);
});

test("safety invariant: src/ui.js contains no forbidden deletion API names or Grimmory mentions", () => {
  const src = fs.readFileSync(path.join(ROOT, "src", "ui.js"), "utf8");
  assert.equal(/removeBlock|deleteBlock|removePage|deletePage|unlinkSync|rmSync/.test(src), false);
  assert.equal(/grimmory/i.test(src), false);
});

test("dist/index.html smoke check exists and has zero node_modules references", () => {
  const distHtmlPath = path.join(ROOT, "dist", "index.html");
  assert.equal(fs.existsSync(distHtmlPath), true, "dist/index.html should exist after npm run build");
  const content = fs.readFileSync(distHtmlPath, "utf8");
  assert.equal(content.includes("node_modules/"), false, "dist/index.html must not reference node_modules/");
  assert.ok(content.includes("./vendor/lsplugin.user.js"));
  assert.ok(content.includes("./index.js"));
});

test("html and trustedHtml tagged template helpers auto-escape values and flatten arrays safely", () => {
  const hostile = `<img src=x onerror=alert(1)>"><script>alert(1)</script>`;
  const rendered = ui.html`<div title="${hostile}">${[
    "plain",
    0,
    null,
    undefined,
    false,
    true,
    [hostile],
    { __html: hostile },
    ui.trustedHtml(`<em>ok</em>`)
  ]}</div>`;

  assert.equal(typeof rendered, "string");
  assert.equal(rendered.includes("<img"), false);
  assert.equal(rendered.includes("<script>"), false);
  assert.ok(rendered.includes("plain0"));
  assert.ok(rendered.includes("[object Object]"));
  assert.ok(rendered.includes("<em>ok</em>"));
  assert.ok(rendered.includes("&lt;img src=x onerror=alert(1)&gt;"));
});

test("renderServerCard shows stability pill for beta/unofficial with metadata tooltip, clean for stable", () => {
  const html = ui.renderPanelHtml({
    activeTab: "server",
    remoteAdapters: [
      {
        id: "srv-stable",
        name: "Stable Server",
        configured: true,
        stability: "stable",
        apiVersionTested: "v2",
        lastVerified: "2026-12-01"
      },
      {
        id: "srv-beta",
        name: "Beta Server",
        configured: true,
        stability: "beta",
        apiVersionTested: "v1.4",
        lastVerified: "2026-12-10"
      },
      {
        id: "srv-unofficial",
        name: "Unofficial Server",
        configured: true,
        stability: "unofficial"
      }
    ]
  });

  // Stable card gets tooltip on name without cluttering pill
  assert.equal(html.includes("lrs-stability-pill-stable"), false);
  assert.ok(html.includes('title="API tested: v2 · Verified: 2026-12-01">Stable Server</span>'));

  // Beta and unofficial pills rendered cleanly
  assert.ok(
    html.includes(
      '<span class="lrs-stability-pill lrs-stability-pill-beta" title="API tested: v1.4 · Verified: 2026-12-10">beta</span>'
    )
  );
  assert.ok(
    html.includes('<span class="lrs-stability-pill lrs-stability-pill-unofficial">unofficial</span>')
  );

  const css = ui.getIframeStyles();
  assert.ok(css.includes(".lrs-stability-pill"));
  assert.ok(css.includes(".lrs-stability-pill-beta"));
  assert.ok(css.includes(".lrs-stability-pill-unofficial"));
});

test("preview card renders filter input only when books.length > 3 and sets data-book-title", () => {
  const threeBooksHtml = ui.renderPanelHtml({
    preview: {
      sourceType: "file",
      syncedBooks: [
        { externalBookId: "1", title: "Alpha Book", added: 1 },
        { externalBookId: "2", title: "Beta Book", added: 1 },
        { externalBookId: "3", title: "Gamma Book", added: 1 }
      ]
    }
  });
  assert.equal(threeBooksHtml.includes('id="lrs-preview-filter"'), false);
  assert.ok(threeBooksHtml.includes('data-book-title="alpha book"'));
  assert.ok(threeBooksHtml.includes('data-book-title="beta book"'));
  assert.ok(threeBooksHtml.includes('data-book-title="gamma book"'));

  const fourBooksHtml = ui.renderPanelHtml({
    preview: {
      sourceType: "remote",
      syncedBooks: [
        { externalBookId: "1", title: "Dune", added: 2 },
        { externalBookId: "2", title: "Focus", added: 1 },
        { externalBookId: "3", title: "Meditations", added: 3 },
        { externalBookId: "4", title: "Clean Code", added: 1 }
      ]
    }
  });
  assert.match(
    fourBooksHtml,
    /<input type="search" id="lrs-preview-filter" class="lrs-input lrs-preview-filter" placeholder="Filter books…" aria-label="Filter preview books" value="" \/>/
  );
  assert.ok(fourBooksHtml.includes('data-book-title="meditations"'));
  assert.ok(fourBooksHtml.includes('data-book-title="clean code"'));

  const css = ui.getIframeStyles();
  assert.ok(css.includes(".lrs-preview-filter"));
});

test("sync history renders optional non-destructive manifest details without delete/undo controls", () => {
  const html = ui.renderPanelHtml({
    syncHistory: [
      {
        timestamp: "2026-12-20T10:15:00Z",
        source: "Kindle",
        bookCount: 2,
        added: 4,
        ok: true,
        createdCount: 6,
        manifestSummary: "Added blocks to Dune and Focus.",
        details: [
          { title: "Dune", added: 4 },
          "Focus (2 added)"
        ]
      },
      {
        timestamp: "2026-12-21T11:00:00Z",
        source: "Readwise",
        bookCount: 1,
        added: 1,
        ok: true,
        details: "Single note appended to Meditations."
      }
    ]
  });

  assert.ok(html.includes('class="lrs-history-manifest"'));
  assert.ok(html.includes("<summary>Sync details</summary>"));
  // Deduplicated: manifestSummary supersedes createdCount
  assert.equal(html.includes("6 blocks added"), false);
  assert.ok(html.includes("Added blocks to Dune and Focus."));
  assert.ok(html.includes("<li>Dune (4 added)</li>"));
  assert.ok(html.includes("<li>Focus (2 added)</li>"));
  assert.ok(html.includes("Single note appended to Meditations."));
  assert.equal(/undo|remove|delete/i.test(html.match(/class="lrs-history-manifest"[\s\S]*?<\/details>/)[0]), false);

  const fallbackHtml = ui.renderPanelHtml({
    syncHistory: [
      {
        timestamp: "2026-12-22T12:00:00Z",
        source: "KOReader",
        bookCount: 1,
        added: 3,
        ok: true,
        createdCount: 3
      }
    ]
  });
  assert.ok(fallbackHtml.includes("3 blocks added"));

  const css = ui.getIframeStyles();
  assert.ok(css.includes(".lrs-history-manifest"));
});

test("panel XSS regression test escapes <img onerror> and <script> across every rendered field", () => {
  const payloads = [
    `<img src=x onerror=alert(1)>`,
    `"><script>alert(1)</script>`
  ];

  for (const payload of payloads) {
    const mainHtml = ui.renderPanelHtml({
      activeTab: "server",
      statusText: payload,
      lastSummary: payload,
      autoSyncNotice: payload,
      selectedServerId: payload,
      remoteAdapters: [
        {
          id: payload,
          name: payload,
          configured: true,
          connectionLabel: payload,
          authStatusLabel: payload,
          shortDescription: payload,
          stability: "beta",
          apiVersionTested: payload,
          lastVerified: payload,
          sessionExpired: true,
          hasCursor: true
        },
        {
          id: `unconn-${payload}`,
          name: payload,
          configured: false,
          shortDescription: payload
        }
      ],
      fileAdapters: [
        {
          id: payload,
          name: payload,
          fileAccept: ".json",
          exportGuide: payload,
          shortDescription: payload
        }
      ],
      showQuickSetup: true,
      quickSetupKeepSignedIn: true,
      quickSetupTargetName: payload,
      quickSetup: {
        title: payload,
        trustNote: payload,
        fields: [
          {
            id: "custom",
            label: payload,
            type: "text",
            placeholder: payload,
            helpText: payload
          }
        ]
      },
      quickSetupValues: { custom: payload },
      quickSetupError: payload,
      errors: [payload, payload],
      warnings: [payload, payload, payload],
      ignoredBooks: [{ id: payload, title: payload }],
      recentBooks: [{ title: payload, pageName: payload, added: 1, updated: 1 }],
      syncHistory: [
        {
          timestamp: "2026-12-25T12:00:00Z",
          source: payload,
          error: payload,
          ok: false,
          createdCount: 2,
          manifestSummary: payload,
          details: [payload, { title: payload, added: 1 }]
        },
        {
          timestamp: "2026-12-25T12:05:00Z",
          source: payload,
          ok: true,
          details: payload
        }
      ]
    });

    assert.equal(/<img\b/i.test(mainHtml), false, `Unescaped <img tag found in main panel for ${payload}`);
    assert.equal(/<script\b/i.test(mainHtml), false, `Unescaped <script tag found in main panel for ${payload}`);

    const previewHtml = ui.renderPanelHtml({
      statusText: payload,
      lastSummary: payload,
      graphName: payload,
      preview: {
        sourceType: "remote",
        sourceLabel: payload,
        graphName: payload,
        emptyHint: payload,
        schemaReport: {
          isDbGraph: true,
          bookTag: payload,
          matchedBookTag: false,
          matchedProperties: [payload],
          missingProperties: [payload],
          quoteTagMatched: true,
          quoteTagName: payload,
          locationMatched: true,
          locationPropertyName: payload,
          sourceMatched: true,
          sourcePropertyName: payload
        },
        sampleNotes: [
          {
            bookTitle: payload,
            pageName: payload,
            isNewPage: true,
            parentText: payload,
            childText: payload
          }
        ],
        syncedBooks: [
          { externalBookId: payload, title: payload, pageName: payload, disambiguated: true, added: 1 },
          { externalBookId: `b2-${payload}`, title: payload, pageName: payload, added: 1 },
          { externalBookId: `b3-${payload}`, title: payload, pageName: payload, added: 1 },
          { externalBookId: `b4-${payload}`, title: payload, pageName: payload, added: 1 }
        ]
      }
    });

    assert.equal(/<img\b/i.test(previewHtml), false, `Unescaped <img tag found in preview panel for ${payload}`);
    assert.equal(/<script\b/i.test(previewHtml), false, `Unescaped <script tag found in preview panel for ${payload}`);
  }
});
