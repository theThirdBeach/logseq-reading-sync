// @ts-check

/**
 * Graph read/write seam wrapping Logseq's DB & Markdown APIs.
 * Every method delegates directly through the provided `logseqApi` so callers
 * passing `createReadOnlyLogseqProxy(logseqApi)` keep strict preview blocking.
 */

/**
 * @typedef {Object} BatchBlockItem
 * @property {string} content
 * @property {Record<string, unknown>} [properties]
 * @property {BatchBlockItem[]} [children]
 */

/**
 * @typedef {Object} GraphWriter
 * @property {boolean} isDbGraph
 * @property {(nameOrUuid: string | number) => Promise<any>} getPage
 * @property {() => Promise<any[]>} getAllPages
 * @property {(pageUuid: string) => Promise<any[]>} getPageBlocksTree
 * @property {(pageUuidOrName: string | number) => Promise<Record<string, unknown> | null>} getPageProperties
 * @property {(uuid: string, opts?: Record<string, unknown>) => Promise<any>} getBlock
 * @property {(uuid: string) => Promise<Record<string, unknown> | null>} getBlockProperties
 * @property {() => Promise<any[]>} getAllTags
 * @property {() => Promise<any[]>} getAllProperties
 * @property {(key: string) => Promise<any>} getProperty
 * @property {(datascriptQuery: string, ...args: unknown[]) => Promise<any[]>} query
 * @property {(name: string, properties?: Record<string, unknown>, opts?: Record<string, unknown>) => Promise<any>} createPage
 * @property {(date: Date | string) => Promise<any>} createJournalPage
 * @property {(tagName: string) => Promise<any>} createTag
 * @property {(key: string, schema?: Record<string, unknown>) => Promise<any>} upsertProperty
 * @property {(tagUuidOrId: string | number, propIdent: string) => Promise<any>} addTagProperty
 * @property {(blockUuid: string, tagUuidOrId: string | number) => Promise<any>} addBlockTag
 * @property {(targetUuid: string, content: string, opts?: Record<string, unknown>) => Promise<any>} insertBlock
 * @property {(srcBlock: string, batch: BatchBlockItem | BatchBlockItem[], opts?: Record<string, unknown>) => Promise<any>} insertBatchBlock
 * @property {(pageUuid: string, content: string, opts?: Record<string, unknown>) => Promise<any>} appendBlockInPage
 * @property {(pageUuid: string, content: string, opts?: Record<string, unknown>) => Promise<any>} prependBlockInPage
 * @property {(uuid: string, content: string, opts?: Record<string, unknown>) => Promise<any>} updateBlock
 * @property {(uuid: string, key: string, value: unknown, opts?: Record<string, unknown>) => Promise<any>} upsertBlockProperty
 */

/**
 * Recursively inserts a single batch item and its children using `insertBlock`.
 * Used as a graceful fallback when `Editor.insertBatchBlock` is unavailable.
 *
 * @param {any} logseqApi
 * @param {string} targetUuid
 * @param {BatchBlockItem} item
 * @param {Record<string, unknown>} insertOpts
 * @returns {Promise<any>}
 */
async function insertBatchItemSequentially(logseqApi, targetUuid, item, insertOpts) {
  const created = await logseqApi.Editor.insertBlock(targetUuid, item.content, insertOpts);
  if (created && created.uuid && item.properties && typeof logseqApi?.Editor?.upsertBlockProperty === "function") {
    for (const [k, v] of Object.entries(item.properties)) {
      await logseqApi.Editor.upsertBlockProperty(created.uuid, k, v);
    }
  }
  if (created && created.uuid && Array.isArray(item.children) && item.children.length > 0) {
    const createdChildren = [];
    for (const child of item.children) {
      const childCreated = await insertBatchItemSequentially(logseqApi, created.uuid, child, {
        sibling: false
      });
      if (childCreated) createdChildren.push(childCreated);
    }
    created.children = createdChildren;
  }
  return created;
}

/**
 * Creates a graph writer bound to a Logseq plugin API (or read-only preview proxy).
 *
 * @param {any} logseqApi
 * @param {boolean} isDbGraph
 * @returns {GraphWriter}
 */
export function createGraphWriter(logseqApi, isDbGraph) {
  const dbMode = Boolean(isDbGraph);

  /**
   * @param {string} srcBlock
   * @param {BatchBlockItem | BatchBlockItem[]} batch
   * @param {Record<string, unknown>} [opts]
   */
  async function insertBatchBlock(srcBlock, batch, opts) {
    // When running behind createReadOnlyLogseqProxy, `Editor.insertBatchBlock` is
    // a function that throws "Blocked write attempt during preview: Editor.insertBatchBlock".
    // Always invoke it directly when present so preview blocking and real errors propagate.
    if (typeof logseqApi?.Editor?.insertBatchBlock === "function") {
      return logseqApi.Editor.insertBatchBlock(srcBlock, batch, opts);
    }
    if (typeof logseqApi?.Editor?.insertBlock !== "function") {
      return null;
    }

    const items = Array.isArray(batch) ? batch : batch ? [batch] : [];
    if (items.length === 0) return [];

    const baseOpts = opts && typeof opts === "object" ? opts : {};
    const isSibling = baseOpts.sibling === true;
    const isBefore = baseOpts.before === true;
    const results = [];

    if (isBefore) {
      // Insert in reverse order when prepending so natural item order is preserved
      for (let i = items.length - 1; i >= 0; i--) {
        const created = await insertBatchItemSequentially(logseqApi, srcBlock, items[i], {
          ...baseOpts,
          before: true
        });
        if (created) results.unshift(created);
      }
      return results;
    }

    let anchorUuid = srcBlock;
    for (let i = 0; i < items.length; i++) {
      const itemOpts = isSibling
        ? { ...baseOpts, sibling: true, before: false }
        : { ...baseOpts, sibling: false };
      const created = await insertBatchItemSequentially(
        logseqApi,
        isSibling ? anchorUuid : srcBlock,
        items[i],
        itemOpts
      );
      if (created) {
        results.push(created);
        if (isSibling && created.uuid) {
          anchorUuid = created.uuid;
        }
      }
    }
    return results;
  }

  return {
    isDbGraph: dbMode,

    // Read primitives
    async getPage(nameOrUuid) {
      if (typeof logseqApi?.Editor?.getPage !== "function") return null;
      return logseqApi.Editor.getPage(nameOrUuid);
    },
    async getAllPages() {
      if (typeof logseqApi?.Editor?.getAllPages !== "function") return [];
      return (await logseqApi.Editor.getAllPages()) || [];
    },
    async getPageBlocksTree(pageUuid) {
      if (typeof logseqApi?.Editor?.getPageBlocksTree !== "function") return [];
      return (await logseqApi.Editor.getPageBlocksTree(pageUuid)) || [];
    },
    async getPageProperties(pageUuidOrName) {
      if (typeof logseqApi?.Editor?.getPageProperties !== "function") return null;
      return logseqApi.Editor.getPageProperties(pageUuidOrName);
    },
    async getBlock(uuid, opts) {
      if (typeof logseqApi?.Editor?.getBlock !== "function") return null;
      return logseqApi.Editor.getBlock(uuid, opts);
    },
    async getBlockProperties(uuid) {
      if (typeof logseqApi?.Editor?.getBlockProperties !== "function") return null;
      return logseqApi.Editor.getBlockProperties(uuid);
    },
    async getAllTags() {
      if (typeof logseqApi?.Editor?.getAllTags !== "function") return [];
      return (await logseqApi.Editor.getAllTags()) || [];
    },
    async getAllProperties() {
      if (typeof logseqApi?.Editor?.getAllProperties !== "function") return [];
      return (await logseqApi.Editor.getAllProperties()) || [];
    },
    async getProperty(key) {
      if (typeof logseqApi?.Editor?.getProperty !== "function") return null;
      return logseqApi.Editor.getProperty(key);
    },
    async query(datascriptQuery, ...args) {
      if (typeof logseqApi?.DB?.datascriptQuery !== "function") return [];
      return logseqApi.DB.datascriptQuery(datascriptQuery, ...args);
    },

    // Write primitives
    async createPage(name, properties, opts) {
      return logseqApi.Editor.createPage(name, properties, opts);
    },
    async createJournalPage(date) {
      return logseqApi.Editor.createJournalPage(date);
    },
    async createTag(tagName) {
      return logseqApi.Editor.createTag(tagName);
    },
    async upsertProperty(key, schema) {
      return logseqApi.Editor.upsertProperty(key, schema);
    },
    async addTagProperty(tagUuidOrId, propIdent) {
      if (typeof logseqApi?.Editor?.addTagProperty !== "function") return undefined;
      return logseqApi.Editor.addTagProperty(tagUuidOrId, propIdent);
    },
    async addBlockTag(blockUuid, tagUuidOrId) {
      if (typeof logseqApi?.Editor?.addBlockTag !== "function") return undefined;
      return logseqApi.Editor.addBlockTag(blockUuid, tagUuidOrId);
    },
    async insertBlock(targetUuid, content, opts) {
      return logseqApi.Editor.insertBlock(targetUuid, content, opts);
    },
    insertBatchBlock,
    async appendBlockInPage(pageUuid, content, opts) {
      return opts !== undefined
        ? logseqApi.Editor.appendBlockInPage(pageUuid, content, opts)
        : logseqApi.Editor.appendBlockInPage(pageUuid, content);
    },
    async prependBlockInPage(pageUuid, content, opts) {
      return opts !== undefined
        ? logseqApi.Editor.prependBlockInPage(pageUuid, content, opts)
        : logseqApi.Editor.prependBlockInPage(pageUuid, content);
    },
    async updateBlock(uuid, content, opts) {
      return opts !== undefined
        ? logseqApi.Editor.updateBlock(uuid, content, opts)
        : logseqApi.Editor.updateBlock(uuid, content);
    },
    async upsertBlockProperty(uuid, key, value, opts) {
      if (typeof logseqApi?.Editor?.upsertBlockProperty !== "function") return undefined;
      return logseqApi.Editor.upsertBlockProperty(uuid, key, value, opts);
    }
  };
}

export default { createGraphWriter };
