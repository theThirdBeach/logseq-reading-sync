/**
 * Shared TypeScript declaration types for logseq-reading-sync (checkJs).
 */

export interface Book {
  sourceId: string;
  externalBookId: string;
  title: string;
  subtitle: string;
  authors: string[];
  year: string;
  publisher: string;
  isbn: string;
  externalUrl: string;
  hasFullMetadata: boolean;
  citation: string;
}

export interface Entry {
  syncId: string;
  sourceId: string;
  entryType: string;
  text: string;
  note: string;
  locator: string;
  color: string;
  createdAt: string;
  updatedAt: string;
  contentHash: string;
  position?: number | string;
  style?: string;
  chapter?: string;
}

export interface SyncPayload {
  book: Book;
  entries: Entry[];
}

export interface AuthSession {
  baseUrl?: string;
  username?: string;
  accessToken?: string;
  refreshToken?: string;
  apiToken?: string;
  expires?: number;
  expiresAt?: number;
  password?: string;
  [key: string]: unknown;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface AuthStore {
  getSession(adapterId: string): AuthSession | null;
  setSession(
    adapterId: string,
    session: AuthSession | null,
    opts?: { persist?: boolean; allowBasicSecret?: boolean }
  ): AuthSession | null;
  updateSessionTokens(adapterId: string, partialTokens: Partial<AuthSession> | null): AuthSession | null;
  clearSession(adapterId: string): void;
  clearAllMemory(): void;
  hasPersistedSession(adapterId: string): boolean;
  isSignedIn(adapterId: string): boolean;
}

export interface QuickSetupField {
  id: string;
  label: string;
  type: string;
  placeholder?: string;
  required?: boolean;
  secret?: boolean;
  helpText?: string;
}

export interface QuickSetupConfig {
  title: string;
  urlPlaceholder?: string;
  usernamePlaceholder?: string;
  passwordPlaceholder?: string;
  note?: string;
  defaultKeepSignedIn?: boolean;
  trustNote?: string;
  fields?: QuickSetupField[];
}

export interface AdapterContext {
  settings?: Record<string, unknown>;
  session?: AuthSession | null;
  credentials?: Record<string, unknown>;
  onSessionUpdated?: (nextSession: AuthSession) => void;
  fetchFn?: typeof fetch;
  logger?: Console;
  signal?: AbortSignal;
  cursor?: string;
  since?: string;
  fullResync?: boolean;
  returnEnvelope?: boolean;
  fileName?: string;
  fileText?: string;
  fileBuffer?: ArrayBuffer | Uint8Array;
}

export type AdapterStability = "stable" | "beta" | "unofficial";

export interface ReadingSourceAdapter {
  id: string;
  name: string;
  kind: "remote" | "file";
  authType?: "login-refresh" | "api-token" | "oauth-password" | "webdav";
  apiVersionTested?: string;
  stability?: AdapterStability;
  lastVerified?: string;
  shortDescription?: string;
  fileAccept?: string;
  multipleFiles?: boolean;
  readAsBinary?: boolean;
  emptyHint?: string;
  exportGuide?: string;
  quickSetup?: QuickSetupConfig;
  isConfigured(settings: Record<string, unknown>, session?: AuthSession | null): boolean;
  signIn?(ctx: AdapterContext): Promise<{ ok: boolean; session?: AuthSession; info?: Record<string, unknown>; error?: string }>;
  signOut?(ctx: AdapterContext): Promise<void> | void;
  fetch(ctx: AdapterContext): Promise<SyncPayload[] | { payloads: SyncPayload[]; nextCursor?: string }>;
  testConnection?(ctx: AdapterContext): Promise<Record<string, unknown>>;
  getSecurityWarnings?(settings: Record<string, unknown>): string | string[] | null;
  canHandleFile?(fileName: string, fileText: string): boolean;
  getSettingsSchema?(): Array<Record<string, unknown>>;
  onSettingsChanged?(): void;
}

export interface FormatEntryOptions {
  entryLayout?: "note-first" | "quote-first" | "flat" | string;
  quoteStyle?: "blockquote" | "quote-tag" | string;
  suppressLocator?: boolean;
  hasLocationProp?: boolean;
  includeSourceLink?: boolean;
  sourceTitle?: string;
}

export interface FormattedEntryBlocks {
  parentText: string;
  childText: string | null;
  parentIsQuote: boolean;
  childIsQuote: boolean;
  locator: string;
}

export interface HttpResponseLike {
  ok?: boolean;
  status?: number;
  url?: string;
  headers?: Headers | Record<string, unknown> | null;
  body?: { getReader?: () => ReadableStreamDefaultReader<Uint8Array> } | null;
  text?: () => Promise<string>;
  json?: () => Promise<unknown>;
}

export interface HttpSafeFetchOptions {
  timeoutMs?: number;
  serverName?: string;
  detectCors?: boolean;
  unreachableError?: string;
  redirectError?: string;
}

export interface ParseJsonSafeOptions {
  maxBytes?: number;
  nonServerError?: string;
}

export interface TemplateTagCollision {
  parentSegment: string;
  template: string;
  suggestedTemplate: string;
}

export interface SchemaReport {
  isDbGraph: boolean;
  bookTag: string;
  matchedBookTag: boolean;
  matchedProperties: string[];
  missingProperties: string[];
  quoteTagName: string;
  quoteTagMatched: boolean;
  locationPropertyName: string;
  locationMatched: boolean;
  sourcePropertyName: string;
  sourceMatched: boolean;
  missingColorTags: string[];
  willCreateColorTags: string[];
  templateTagCollision: TemplateTagCollision | null;
}
