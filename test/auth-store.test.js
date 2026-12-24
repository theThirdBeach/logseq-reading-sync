"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const authStoreModule = require("../src/auth-store");

function createMemoryStorage() {
  const data = new Map();
  return {
    data,
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    },
    removeItem(key) {
      data.delete(key);
    }
  };
}

test("auth-store keeps RAM-only sessions out of storage and returns clones", () => {
  const storage = createMemoryStorage();
  const store = authStoreModule.createAuthStore({ storage });

  const saved = store.setSession("grimmory", {
    baseUrl: "https://books.example.com",
    username: "reader",
    accessToken: "tok-1",
    refreshToken: "ref-1",
    expires: 1700000000000
  });

  assert.equal(saved.accessToken, "tok-1");
  assert.equal(store.isSignedIn("grimmory"), true);
  assert.equal(store.hasPersistedSession("grimmory"), false);
  assert.equal(storage.data.size, 0);

  // Mutating returned object does not mutate store state
  saved.accessToken = "mutated";
  const loaded = store.getSession("grimmory");
  assert.equal(loaded.accessToken, "tok-1");
  loaded.refreshToken = "mutated-ref";
  assert.equal(store.getSession("grimmory").refreshToken, "ref-1");

  // clearAllMemory wipes RAM-only sessions completely
  store.clearAllMemory();
  assert.equal(store.getSession("grimmory"), null);
  assert.equal(store.isSignedIn("grimmory"), false);
});

test("auth-store persists only when persist=true and clears persisted entry when downgraded to RAM-only", () => {
  const storage = createMemoryStorage();
  const store = authStoreModule.createAuthStore({ storage });
  const key = `${authStoreModule.STORAGE_PREFIX}grimmory`;

  store.setSession(
    "grimmory",
    {
      baseUrl: "https://books.example.com",
      username: "reader",
      accessToken: "tok-1",
      refreshToken: "ref-1",
      expires: 1700000000000
    },
    { persist: true }
  );

  assert.equal(store.hasPersistedSession("grimmory"), true);
  assert.equal(storage.data.has(key), true);
  assert.equal(JSON.parse(storage.getItem(key)).refreshToken, "ref-1");

  // Fresh store instance reads persisted session from storage and caches it
  const reloadedStore = authStoreModule.createAuthStore({ storage });
  assert.equal(reloadedStore.isSignedIn("grimmory"), true);
  assert.equal(reloadedStore.getSession("grimmory").accessToken, "tok-1");

  // Setting persist: false removes any previously persisted entry
  reloadedStore.setSession(
    "grimmory",
    {
      baseUrl: "https://books.example.com",
      username: "reader",
      accessToken: "tok-2",
      refreshToken: "ref-2",
      expires: 1700000001000
    },
    { persist: false }
  );
  assert.equal(reloadedStore.hasPersistedSession("grimmory"), false);
  assert.equal(storage.data.has(key), false);
  assert.equal(reloadedStore.getSession("grimmory").accessToken, "tok-2");
});

test("auth-store strips password by default unless allowBasicSecret=true", () => {
  const storage = createMemoryStorage();
  const store = authStoreModule.createAuthStore({ storage });

  const stripped = store.setSession(
    "grimmory",
    {
      baseUrl: "https://books.example.com",
      username: "reader",
      password: "super-secret-password",
      accessToken: "tok-1",
      refreshToken: "ref-1"
    },
    { persist: true }
  );
  assert.equal("password" in stripped, false);
  assert.equal("password" in store.getSession("grimmory"), false);
  const rawGrimmory = JSON.parse(storage.getItem(`${authStoreModule.STORAGE_PREFIX}grimmory`));
  assert.equal("password" in rawGrimmory, false);

  // updateSessionTokens also strips password for non-basic sessions
  const updated = store.updateSessionTokens("grimmory", {
    accessToken: "tok-2",
    password: "should-be-stripped"
  });
  assert.equal(updated.accessToken, "tok-2");
  assert.equal("password" in updated, false);
  assert.equal(
    "password" in JSON.parse(storage.getItem(`${authStoreModule.STORAGE_PREFIX}grimmory`)),
    false
  );

  // allowBasicSecret: true preserves password for adapters requiring it
  const basic = store.setSession(
    "webdav",
    {
      baseUrl: "https://dav.example.com",
      username: "dav-user",
      password: "app-password"
    },
    { persist: true, allowBasicSecret: true }
  );
  assert.equal(basic.password, "app-password");

  const reloaded = authStoreModule.createAuthStore({ storage });
  assert.equal(reloaded.getSession("webdav").password, "app-password");
});

test("auth-store updateSessionTokens merges and persists atomically even on cold reload", () => {
  const storage = createMemoryStorage();
  const key = `${authStoreModule.STORAGE_PREFIX}grimmory`;
  storage.setItem(
    key,
    JSON.stringify({
      baseUrl: "https://books.example.com",
      username: "reader",
      accessToken: "old-tok",
      refreshToken: "old-ref",
      expires: 1700000000000
    })
  );

  const store = authStoreModule.createAuthStore({ storage });
  const updated = store.updateSessionTokens("grimmory", {
    accessToken: "new-tok",
    refreshToken: "new-ref",
    expires: 1700003600000
  });

  assert.equal(updated.baseUrl, "https://books.example.com");
  assert.equal(updated.username, "reader");
  assert.equal(updated.accessToken, "new-tok");
  assert.equal(updated.refreshToken, "new-ref");
  assert.equal(updated.expires, 1700003600000);

  const persisted = JSON.parse(storage.getItem(key));
  assert.equal(persisted.accessToken, "new-tok");
  assert.equal(persisted.refreshToken, "new-ref");
  assert.equal(persisted.expires, 1700003600000);

  // Returns null if no session exists
  assert.equal(store.updateSessionTokens("nonexistent", { accessToken: "x" }), null);

  // RAM-only update does not write to storage
  store.setSession("ram-only", { accessToken: "r1", refreshToken: "rr1" }, { persist: false });
  const ramUpdated = store.updateSessionTokens("ram-only", { accessToken: "r2" });
  assert.equal(ramUpdated.accessToken, "r2");
  assert.equal(ramUpdated.refreshToken, "rr1");
  assert.equal(store.hasPersistedSession("ram-only"), false);
});

test("auth-store clearSession removes both memory and storage while clearAllMemory keeps storage", () => {
  const storage = createMemoryStorage();
  const store = authStoreModule.createAuthStore({ storage });

  store.setSession("grimmory", { accessToken: "p1", refreshToken: "pr1" }, { persist: true });
  store.setSession("temp", { accessToken: "t1" }, { persist: false });

  // clearAllMemory wipes RAM only (beforeunload behavior)
  store.clearAllMemory();
  assert.equal(store.hasPersistedSession("grimmory"), true);
  assert.equal(store.getSession("temp"), null);
  // Persisted session reloads on demand
  assert.equal(store.getSession("grimmory").accessToken, "p1");

  // clearSession wipes BOTH memory and storage
  store.clearSession("grimmory");
  assert.equal(store.hasPersistedSession("grimmory"), false);
  assert.equal(store.getSession("grimmory"), null);
  assert.equal(store.isSignedIn("grimmory"), false);
});

test("auth-store default singleton works safely in Node without localStorage", () => {
  authStoreModule.clearAllMemory();
  assert.equal(authStoreModule.getSession("grimmory"), null);
  assert.equal(authStoreModule.hasPersistedSession("grimmory"), false);
  assert.equal(authStoreModule.isSignedIn("grimmory"), false);
  authStoreModule.setSession("grimmory", { accessToken: "mem-tok" });
  assert.equal(authStoreModule.isSignedIn("grimmory"), true);
  authStoreModule.clearAllMemory();
  assert.equal(authStoreModule.isSignedIn("grimmory"), false);
});
