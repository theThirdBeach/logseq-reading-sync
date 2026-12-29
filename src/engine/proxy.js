// @ts-check

export const BLOCKED_TOP_LEVEL_METHODS = new Set([
  "updateSettings",
  "useSettingsSchema"
]);

export const ALLOWED_TOP_LEVEL_PROPS = new Set([
  "baseInfo",
  "settings",
  "Editor",
  "App",
  "DB"
]);

export const ALLOWED_EDITOR_METHODS = new Set([
  "getPage",
  "getAllPages",
  "getPageBlocksTree",
  "getPageProperties",
  "getBlock",
  "getBlockProperties",
  "getAllTags",
  "getAllProperties",
  "getProperty",
  "getCurrentPage",
  "getCurrentBlock",
  "getSelectedBlocks",
  "isPageBlock",
  "checkCurrentIsDbGraph"
]);

export const ALLOWED_APP_METHODS = new Set([
  "getCurrentGraph",
  "getUserConfigs",
  "getCurrentThemeMode",
  "checkCurrentIsDbGraph",
  "getInfo"
]);

export const ALLOWED_DB_METHODS = new Set([
  "datascriptQuery",
  "q",
  "customQuery"
]);

/**
 * Wraps a Logseq sub-namespace (Editor, App, DB) in a strict read-only Proxy.
 * Preserves `Reflect.get(target, prop, target)` so `LSPluginUser` WeakMap
 * private getters continue working when accessed through the proxy.
 *
 * @param {any} ns
 * @param {Set<string>} allowedSet
 * @param {string} prefix
 * @returns {any}
 */
export function wrapReadOnlyNamespace(ns, allowedSet, prefix) {
  if (!ns || (typeof ns !== "object" && typeof ns !== "function")) {
    return ns;
  }
  return new Proxy(ns, {
    get(target, prop) {
      if (typeof prop === "string") {
        if (prop === "then" && !allowedSet.has(prop)) {
          return undefined;
        }
        if (!allowedSet.has(prop)) {
          const fullName = prefix ? `${prefix}.${prop}` : prop;
          return function () {
            throw new Error(`Blocked write attempt during preview: ${fullName}`);
          };
        }
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
}

/**
 * Wraps a Logseq plugin API instance in a strict read-only Proxy that blocks
 * all mutating top-level and namespace methods during dryRun previews.
 *
 * @param {any} logseqApi
 * @returns {any}
 */
export function createReadOnlyLogseqProxy(logseqApi) {
  if (!logseqApi || (typeof logseqApi !== "object" && typeof logseqApi !== "function")) {
    return logseqApi;
  }
  /** @type {Record<string, Set<string>>} */
  const namespaceConfigs = {
    Editor: ALLOWED_EDITOR_METHODS,
    App: ALLOWED_APP_METHODS,
    DB: ALLOWED_DB_METHODS
  };
  /** @type {Map<string, { raw: any; proxy: any }>} */
  const namespaceProxies = new Map();
  return new Proxy(logseqApi, {
    get(target, prop) {
      if (typeof prop === "string") {
        if (prop === "then") {
          return undefined;
        }
        if (BLOCKED_TOP_LEVEL_METHODS.has(prop)) {
          return function () {
            throw new Error(`Blocked write attempt during preview: ${prop}`);
          };
        }
        if (Object.prototype.hasOwnProperty.call(namespaceConfigs, prop)) {
          const sub = Reflect.get(target, prop, target);
          if (!sub || (typeof sub !== "object" && typeof sub !== "function")) {
            return sub;
          }
          let cached = namespaceProxies.get(prop);
          if (!cached || cached.raw !== sub) {
            cached = {
              raw: sub,
              proxy: wrapReadOnlyNamespace(sub, namespaceConfigs[prop], prop)
            };
            namespaceProxies.set(prop, cached);
          }
          return cached.proxy;
        }
        if (!ALLOWED_TOP_LEVEL_PROPS.has(prop)) {
          return function () {
            throw new Error(`Blocked write attempt during preview: ${String(prop)}`);
          };
        }
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
}

export default {
  BLOCKED_TOP_LEVEL_METHODS,
  ALLOWED_TOP_LEVEL_PROPS,
  ALLOWED_EDITOR_METHODS,
  ALLOWED_APP_METHODS,
  ALLOWED_DB_METHODS,
  wrapReadOnlyNamespace,
  createReadOnlyLogseqProxy
};
