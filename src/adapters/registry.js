// @ts-check

/**
 * ReadingSourceAdapter Contract:
 * {
 *   id: string,                               // Unique adapter ID, e.g. "grimmory"
 *   name: string,                             // Human display name, e.g. "Grimmory"
 *   kind: "remote" | "file",                  // Scheduled HTTP sync vs user-imported file
 *   authType?: "login-refresh" | "api-token" | "oauth-password" | "webdav", // Optional remote auth strategy
 *   apiVersionTested?: string,                // Optional API version verified against this adapter
 *   stability?: "stable" | "beta" | "unofficial", // Optional adapter stability tier
 *   lastVerified?: string,                    // Optional ISO date string when adapter was last verified
 *   shortDescription?: string,                // One-line summary for setup/settings UI
 *   fileAccept?: string,                      // e.g. ".json,.csv" when kind === "file"
 *   multipleFiles?: boolean,                  // Allow selecting multiple files when kind === "file"
 *   readAsBinary?: boolean,                   // Optional flag to read selected files as binary buffers
 *   emptyHint?: string,                       // Friendly guidance when a remote source returns no entries
 *   exportGuide?: string,                     // Short instructions for exporting from a file source
 *   quickSetup?: { ... },                     // Optional inline sign-in drawer descriptor for remote adapters
 *   isConfigured(settings, session?): boolean, // Whether required settings or auth session are present
 *   signIn?(ctx): Promise<{ ok: boolean, session?: object, info?: object, error?: string }>,
 *   signOut?(ctx): Promise<void> | void,
 *   fetch(ctx): Promise<SyncPayload[] | { payloads: SyncPayload[], nextCursor?: string }>,
 *   testConnection?(ctx): Promise<object>,
 *   getSecurityWarnings?(settings): string | string[] | null,
 *   canHandleFile?(fileName, fileText): boolean,
 *   getSettingsSchema?(): Array<object>,
 *   onSettingsChanged?(): void
 * }
 */

const VALID_STABILITIES = new Set(["stable", "beta", "unofficial"]);

/** @type {Map<string, import("../types.js").ReadingSourceAdapter>} */
const adapters = new Map();

/**
 * @param {import("../types.js").ReadingSourceAdapter} adapter
 */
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
  if (
    adapter.apiVersionTested !== undefined &&
    (typeof adapter.apiVersionTested !== "string" || !adapter.apiVersionTested.trim())
  ) {
    throw new Error("Adapter 'apiVersionTested' must be a non-empty string when provided");
  }
  if (adapter.stability !== undefined && !VALID_STABILITIES.has(adapter.stability)) {
    throw new Error("Adapter 'stability' must be 'stable', 'beta', or 'unofficial' when provided");
  }
  if (
    adapter.lastVerified !== undefined &&
    (typeof adapter.lastVerified !== "string" || !adapter.lastVerified.trim())
  ) {
    throw new Error("Adapter 'lastVerified' must be a non-empty string when provided");
  }
}

/**
 * @param {import("../types.js").ReadingSourceAdapter} adapter
 * @returns {import("../types.js").ReadingSourceAdapter}
 */
export function registerAdapter(adapter) {
  validateAdapter(adapter);
  adapters.set(adapter.id, adapter);
  return adapter;
}

/**
 * @param {string} id
 * @returns {import("../types.js").ReadingSourceAdapter | null}
 */
export function getAdapter(id) {
  return adapters.get(id) || null;
}

/**
 * @returns {import("../types.js").ReadingSourceAdapter[]}
 */
export function listAdapters() {
  return Array.from(adapters.values());
}

/**
 * @returns {import("../types.js").ReadingSourceAdapter[]}
 */
export function getRemoteAdapters() {
  return listAdapters().filter((a) => a.kind === "remote");
}

/**
 * @returns {import("../types.js").ReadingSourceAdapter[]}
 */
export function getFileAdapters() {
  return listAdapters().filter((a) => a.kind === "file");
}

/**
 * @returns {void}
 */
export function clearAdapters() {
  adapters.clear();
}

export default {
  registerAdapter,
  getAdapter,
  listAdapters,
  getRemoteAdapters,
  getFileAdapters,
  clearAdapters
};
