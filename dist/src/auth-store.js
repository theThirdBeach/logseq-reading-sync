(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.ReadingSyncAuthStore = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const STORAGE_PREFIX = "logseq-reading-sync:auth:v1:";

  function getDefaultStorage() {
    try {
      if (typeof globalThis === "undefined") return null;
      const desc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
      if (desc && Object.prototype.hasOwnProperty.call(desc, "value")) {
        const s = desc.value;
        if (
          s &&
          typeof s.getItem === "function" &&
          typeof s.setItem === "function" &&
          typeof s.removeItem === "function"
        ) {
          return s;
        }
        return null;
      }
      if (typeof window !== "undefined" && window) {
        const s = window.localStorage;
        if (
          s &&
          typeof s.getItem === "function" &&
          typeof s.setItem === "function" &&
          typeof s.removeItem === "function"
        ) {
          return s;
        }
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  function storageKey(adapterId) {
    return `${STORAGE_PREFIX}${adapterId}`;
  }

  function isValidAdapterId(adapterId) {
    return typeof adapterId === "string" && adapterId.length > 0;
  }

  function sanitizeSession(session, allowBasicSecret) {
    if (!session || typeof session !== "object" || Array.isArray(session)) {
      return null;
    }
    const clone = { ...session };
    if (allowBasicSecret !== true) {
      delete clone.password;
    }
    return clone;
  }

  function createAuthStore(opts) {
    const options = opts && typeof opts === "object" ? opts : {};
    const hasCustomStorage = Object.prototype.hasOwnProperty.call(options, "storage");
    const memory = new Map();

    function resolveStorage() {
      if (hasCustomStorage) {
        const s = options.storage;
        if (
          s &&
          typeof s.getItem === "function" &&
          typeof s.setItem === "function" &&
          typeof s.removeItem === "function"
        ) {
          return s;
        }
        return null;
      }
      return getDefaultStorage();
    }

    function readPersisted(adapterId) {
      const storage = resolveStorage();
      if (!storage) return null;
      try {
        const raw = storage.getItem(storageKey(adapterId));
        if (!raw || typeof raw !== "string") return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return null;
        }
        return parsed;
      } catch (_) {
        return null;
      }
    }

    function writePersisted(adapterId, session) {
      const storage = resolveStorage();
      if (!storage) return false;
      try {
        storage.setItem(storageKey(adapterId), JSON.stringify(session));
        return true;
      } catch (_) {
        return false;
      }
    }

    function removePersisted(adapterId) {
      const storage = resolveStorage();
      if (!storage) return;
      try {
        storage.removeItem(storageKey(adapterId));
      } catch (_) {
        // Ignore storage removal errors in restricted environments.
      }
    }

    function getEntry(adapterId) {
      if (!isValidAdapterId(adapterId)) return null;
      if (memory.has(adapterId)) {
        return memory.get(adapterId);
      }
      const persisted = readPersisted(adapterId);
      if (!persisted) return null;
      const allowBasicSecret = Object.prototype.hasOwnProperty.call(persisted, "password");
      const entry = {
        session: sanitizeSession(persisted, allowBasicSecret),
        persist: true,
        allowBasicSecret
      };
      if (!entry.session) return null;
      memory.set(adapterId, entry);
      return entry;
    }

    function getSession(adapterId) {
      const entry = getEntry(adapterId);
      return entry && entry.session ? { ...entry.session } : null;
    }

    function setSession(adapterId, session, setOpts) {
      if (!isValidAdapterId(adapterId)) return null;
      const cfg = setOpts && typeof setOpts === "object" ? setOpts : {};
      const persist = cfg.persist === true;
      const allowBasicSecret = cfg.allowBasicSecret === true;
      const sanitized = sanitizeSession(session, allowBasicSecret);
      if (!sanitized) {
        clearSession(adapterId);
        return null;
      }
      memory.set(adapterId, {
        session: sanitized,
        persist,
        allowBasicSecret
      });
      if (persist) {
        writePersisted(adapterId, sanitized);
      } else {
        removePersisted(adapterId);
      }
      return { ...sanitized };
    }

    function updateSessionTokens(adapterId, partialTokens) {
      if (!isValidAdapterId(adapterId)) return null;
      if (!partialTokens || typeof partialTokens !== "object" || Array.isArray(partialTokens)) {
        return getSession(adapterId);
      }
      const existing = getEntry(adapterId);
      if (!existing || !existing.session) return null;
      const merged = sanitizeSession(
        { ...existing.session, ...partialTokens },
        existing.allowBasicSecret === true
      );
      if (!merged) return null;
      existing.session = merged;
      memory.set(adapterId, existing);
      if (existing.persist === true) {
        writePersisted(adapterId, merged);
      }
      return { ...merged };
    }

    function clearSession(adapterId) {
      if (!isValidAdapterId(adapterId)) return;
      memory.delete(adapterId);
      removePersisted(adapterId);
    }

    function clearAllMemory() {
      memory.clear();
    }

    function hasPersistedSession(adapterId) {
      if (!isValidAdapterId(adapterId)) return false;
      return readPersisted(adapterId) !== null;
    }

    function isSignedIn(adapterId) {
      return getSession(adapterId) !== null;
    }

    return {
      getSession,
      setSession,
      updateSessionTokens,
      clearSession,
      clearAllMemory,
      hasPersistedSession,
      isSignedIn
    };
  }

  const defaultStore = createAuthStore();

  return {
    STORAGE_PREFIX,
    createAuthStore,
    getSession: defaultStore.getSession,
    setSession: defaultStore.setSession,
    updateSessionTokens: defaultStore.updateSessionTokens,
    clearSession: defaultStore.clearSession,
    clearAllMemory: defaultStore.clearAllMemory,
    hasPersistedSession: defaultStore.hasPersistedSession,
    isSignedIn: defaultStore.isSignedIn
  };
});
