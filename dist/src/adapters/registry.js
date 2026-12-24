(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.ReadingSyncRegistry = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /**
   * ReadingSourceAdapter Contract:
   * {
   *   id: string,                               // Unique adapter ID, e.g. "grimmory"
   *   name: string,                             // Human display name, e.g. "Grimmory"
   *   kind: "remote" | "file",                  // Scheduled HTTP sync vs user-imported file
   *   authType?: "login-refresh" | "api-token" | "oauth-password" | "webdav", // Optional remote auth strategy
   *   shortDescription?: string,                // One-line summary for setup/settings UI
   *   fileAccept?: string,                      // e.g. ".json,.csv" when kind === "file"
   *   multipleFiles?: boolean,                  // Allow selecting multiple files when kind === "file"
   *   readAsBinary?: boolean,                   // Optional flag to read selected files as binary buffers
   *   emptyHint?: string,                       // Friendly guidance when a remote source returns no entries
   *   exportGuide?: string,                     // Short instructions for exporting from a file source
   *   quickSetup?: {                            // Optional inline sign-in drawer descriptor for remote adapters
   *     title: string,
   *     urlPlaceholder?: string,
   *     usernamePlaceholder?: string,
   *     passwordPlaceholder?: string,
   *     note?: string,
   *     defaultKeepSignedIn?: boolean,          // Default state of the "Keep me signed in" toggle
   *     trustNote?: string,                     // Plain-language credential storage explanation
   *     fields?: Array<{                        // Declarative form field definitions
   *       id: string,
   *       label: string,
   *       type: string,
   *       placeholder?: string,
   *       required?: boolean,
   *       secret?: boolean,
   *       helpText?: string
   *     }>
   *   },
   *   isConfigured(settings, session?): boolean, // Whether required settings or auth session are present
   *   signIn?(ctx): Promise<{ ok: boolean, session?: object, info?: object, error?: string }>, // Optional interactive sign-in
   *   signOut?(ctx): Promise<void> | void,      // Optional sign-out cleanup hook
   *   fetch(ctx): Promise<SyncPayload[] | { payloads: SyncPayload[], nextCursor?: string }>, // Returns [{ book, entries }] or envelope when ctx.returnEnvelope === true
   *   testConnection?(ctx): Promise<object>,    // Optional connectivity check for remote adapters
   *   getSecurityWarnings?(settings): string | string[] | null, // Optional transport/security warning(s)
   *   canHandleFile?(fileName, fileText): boolean, // Optional auto-detection for file import routing
   *   getSettingsSchema?(): Array<object>,      // Optional Logseq settings schema descriptors
   *   onSettingsChanged?(): void                // Optional hook invoked when plugin settings change
   * }
   *
   * ctx for remote adapters:
   *   { settings, session?, onSessionUpdated?, fetchFn?, logger?, signal?, cursor?, since?, fullResync?, returnEnvelope? }
   *   - session:          Optional auth session loaded from ReadingSyncAuthStore
   *   - onSessionUpdated: Optional callback invoked with nextSession whenever tokens rotate/refresh
   *   - cursor / since:   Optional ISO timestamp for incremental sync (when !fullResync)
   *   - fullResync:       Optional boolean; when true, ignore cursor/since filtering
   *   - returnEnvelope:   Optional boolean; when true, adapters may return { payloads, nextCursor }
   *                       instead of a plain SyncPayload[] array (plain array remains supported)
   * ctx for file adapters:   { settings, fileName, fileText, logger? }
   */
  const adapters = new Map();

  function validateAdapter(adapter) {
    if (!adapter || typeof adapter !== "object") {
      throw new Error("Adapter must be an object");
    }
    if (!adapter.id || typeof adapter.id !== "string") {
      throw new Error("Adapter must define a non-empty string 'id'");
    }
    if (!adapter.name || typeof adapter.name !== "string") {
      throw new Error("Adapter must define a non-empty string 'name'");
    }
    if (adapter.kind !== "remote" && adapter.kind !== "file") {
      throw new Error("Adapter 'kind' must be 'remote' or 'file'");
    }
    if (typeof adapter.isConfigured !== "function") {
      throw new Error("Adapter must define an 'isConfigured(settings)' function");
    }
    if (typeof adapter.fetch !== "function") {
      throw new Error("Adapter must define a 'fetch(ctx)' function");
    }
  }

  function registerAdapter(adapter) {
    validateAdapter(adapter);
    adapters.set(adapter.id, adapter);
    return adapter;
  }

  function getAdapter(id) {
    return adapters.get(id) || null;
  }

  function listAdapters() {
    return Array.from(adapters.values());
  }

  function getRemoteAdapters() {
    return listAdapters().filter((a) => a.kind === "remote");
  }

  function getFileAdapters() {
    return listAdapters().filter((a) => a.kind === "file");
  }

  function clearAdapters() {
    adapters.clear();
  }

  return {
    registerAdapter,
    getAdapter,
    listAdapters,
    getRemoteAdapters,
    getFileAdapters,
    clearAdapters
  };
});
