import model from "../model.js";
import {
  MAX_CREATED_BLOCKS,
  createAbortControllerSafe,
  isAbortError,
  isSessionExpiredError,
  normalizeBookId,
  normalizeIsbnValue,
  findPagePropValue,
  formatBookTitlesHint,
  appendAll,
  safeLogWarn,
  formatErrorWithCorsHint,
  formatStats
} from "./constants.js";
import {
  buildNonSecretSettingsPatch,
  checkInsecureHttp,
  computeSettingsHash,
  collectInsecureHttpWarnings
} from "./settings-schema.js";

function createRemoteSyncController({
  api,
  registry,
  engine,
  fetchFn,
  uiState,
  runtimeState,
  stateStore,
  scheduler,
  auth,
  getSettings,
  notify,
  clearPendingPreviewCache,
  getPanelController,
  getImportPipeline,
  getPreferredRemoteAdapter
}) {
  let legacyMigrationPromise = null;

  function getRemoteEmptyHint(remotes) {
    const withHint = (remotes || []).find((r) => r && r.emptyHint);
    return (
      (withHint && withHint.emptyHint) ||
      "No highlights or notes were returned by this source yet."
    );
  }

  function getSessionExpiredFallbackMsg(adapter) {
    const name = (adapter && adapter.name) || "your server";
    return `Your ${name} session expired. Sign in again from the Library Server tab.`;
  }

  async function safeCheckIsDbGraph() {
    if (!api || !api.App || typeof api.App.checkCurrentIsDbGraph !== "function") {
      return null;
    }
    try {
      return Boolean(await api.App.checkCurrentIsDbGraph());
    } catch (_) {
      return null;
    }
  }

  async function resolveEmptySchemaReport(settings) {
    const isDbGraph = await safeCheckIsDbGraph();
    if (isDbGraph === null) return null;
    if (isDbGraph === false) {
      return {
        isDbGraph: false,
        bookTag: String(settings.bookTag || "Book").trim(),
        matchedBookTag: false,
        matchedProperties: [],
        missingProperties: []
      };
    }
    if (engine && typeof engine.resolveSchema === "function") {
      try {
        const schema = await engine.resolveSchema(api, settings, true, { dryRun: true });
        return {
          isDbGraph: Boolean(schema && schema.isDbGraph),
          bookTag: String(settings.bookTag || "Book").trim(),
          matchedBookTag: Boolean(schema && schema.matchedBookTag),
          matchedProperties: Array.isArray(schema && schema.matchedMetadataProps)
            ? [...schema.matchedMetadataProps]
            : [],
          missingProperties: Array.isArray(schema && schema.missingMetadataProps)
            ? [...schema.missingMetadataProps]
            : []
        };
      } catch (_) {
        return null;
      }
    }
    return null;
  }

  function needsLegacyGrimmoryMigration() {
    const settings = getSettings();
    const legacyPassword =
      settings && typeof settings.grimmoryPassword === "string" ? settings.grimmoryPassword : "";
    const url = settings && settings.grimmoryUrl ? String(settings.grimmoryUrl).trim() : "";
    const username =
      settings && settings.grimmoryUsername ? String(settings.grimmoryUsername).trim() : "";
    if (!legacyPassword || !url || !username) return false;
    const grimmory =
      registry && typeof registry.getAdapter === "function"
        ? registry.getAdapter("grimmory")
        : null;
    if (!grimmory || typeof grimmory.signIn !== "function") return false;
    if (auth.getSession("grimmory")) return false;
    return true;
  }

  async function maybeMigrateLegacyGrimmoryPassword() {
    if (legacyMigrationPromise) {
      return legacyMigrationPromise;
    }
    if (!needsLegacyGrimmoryMigration()) {
      return { migrated: false };
    }
    const settings = getSettings();
    const legacyPassword = String(settings.grimmoryPassword);
    const url = String(settings.grimmoryUrl).trim();
    const username = String(settings.grimmoryUsername).trim();
    const grimmory = registry.getAdapter("grimmory");

    legacyMigrationPromise = (async () => {
      try {
        const res = await grimmory.signIn({
          url,
          username,
          password: legacyPassword,
          settings,
          fetchFn
        });
        if (!res || res.ok === false || !res.session) {
          return { migrated: false };
        }
        auth.setSession("grimmory", res.session, {
          persist: true,
          allowBasicSecret: false
        });
        delete runtimeState.sessionExpiredMap.grimmory;
        const scrubPatch = { grimmoryPassword: "" };
        runtimeState.pendingSettingsPatch = {
          ...(runtimeState.pendingSettingsPatch || {}),
          ...scrubPatch
        };
        runtimeState.selfSettingsUpdateUntil = Date.now() + 2000;
        if (api && typeof api.updateSettings === "function") {
          await api.updateSettings(scrubPatch);
        } else if (api) {
          api.settings = { ...(api.settings || {}), ...scrubPatch };
        }
        return { migrated: true };
      } catch (err) {
        safeLogWarn("[Reading Sync] Legacy Grimmory password migration deferred:", err);
        return { migrated: false };
      } finally {
        legacyMigrationPromise = null;
      }
    })();

    return legacyMigrationPromise;
  }

  async function signOutAdapter(adapterId) {
    const id = String(adapterId || "").trim();
    if (!id) return false;
    const adapter =
      registry && typeof registry.getAdapter === "function" ? registry.getAdapter(id) : null;
    const adapterName = (adapter && adapter.name) || id;
    if (adapter && typeof adapter.signOut === "function") {
      try {
        await adapter.signOut({
          settings: getSettings(),
          session: auth.getSession(id),
          fetchFn
        });
      } catch (_) {
        // Non-fatal sign-out hook error
      }
    }
    auth.clearSession(id);
    delete runtimeState.sessionExpiredMap[id];
    if (uiState.showQuickSetup && uiState.quickSetupAdapterId === id) {
      uiState.showQuickSetup = false;
      uiState.quickSetupError = "";
    }
    uiState.statusText = `Signed out of ${adapterName}.`;
    uiState.statusLevel = "info";
    getPanelController().renderPanel();
    return true;
  }

  async function toggleServerEnabled(adapterId, explicitEnabled) {
    const id = String(adapterId || "").trim();
    if (!id) return false;
    const adapter =
      registry && typeof registry.getAdapter === "function" ? registry.getAdapter(id) : null;
    const adapterName = (adapter && adapter.name) || id;
    const settings = getSettings();
    const enabledKey = `${id}Enabled`;
    const currentlyEnabled = settings[enabledKey] !== false;
    const nextEnabled =
      typeof explicitEnabled === "boolean" ? explicitEnabled : !currentlyEnabled;
    const patch = { [enabledKey]: nextEnabled };
    const prevPending = runtimeState.pendingSettingsPatch;
    runtimeState.pendingSettingsPatch = {
      ...(runtimeState.pendingSettingsPatch || {}),
      ...patch
    };
    runtimeState.selfSettingsUpdateUntil = Date.now() + 2000;
    try {
      if (api && typeof api.updateSettings === "function") {
        await api.updateSettings(patch);
      } else if (api) {
        api.settings = { ...(api.settings || {}), ...patch };
      }
    } catch (err) {
      runtimeState.pendingSettingsPatch = prevPending;
      runtimeState.selfSettingsUpdateUntil = 0;
      throw err;
    }
    uiState.statusText = nextEnabled
      ? `Resumed ${adapterName} sync.`
      : `Paused ${adapterName} sync (login saved).`;
    uiState.statusLevel = nextEnabled ? "success" : "info";
    getPanelController().renderPanel();
    return nextEnabled;
  }

  async function saveQuickSetup(adapterIdOrValues, maybeValues, keepSignedInArg) {
    const panel = getPanelController();
    let adapterId = "";
    let rawValues = {};
    let keepSignedInOverride;

    if (typeof adapterIdOrValues === "string") {
      adapterId = adapterIdOrValues.trim();
      rawValues = maybeValues && typeof maybeValues === "object" ? { ...maybeValues } : {};
      if (typeof keepSignedInArg === "boolean") {
        keepSignedInOverride = keepSignedInArg;
      } else if (typeof rawValues.keepSignedIn === "boolean") {
        keepSignedInOverride = rawValues.keepSignedIn;
      }
    } else if (adapterIdOrValues && typeof adapterIdOrValues === "object") {
      rawValues = { ...adapterIdOrValues };
      adapterId = String(rawValues.adapterId || "").trim();
      if (typeof rawValues.keepSignedIn === "boolean") {
        keepSignedInOverride = rawValues.keepSignedIn;
      } else if (typeof maybeValues === "boolean") {
        keepSignedInOverride = maybeValues;
      }
    }

    if (!adapterId) {
      adapterId =
        uiState.quickSetupAdapterId ||
        (registry && typeof registry.getAdapter === "function" && registry.getAdapter("grimmory")
          ? "grimmory"
          : (getPreferredRemoteAdapter() && getPreferredRemoteAdapter().id) || "grimmory");
    }

    const adapter =
      registry && typeof registry.getAdapter === "function"
        ? registry.getAdapter(adapterId)
        : null;
    const adapterName = (adapter && adapter.name) || adapterId;
    const authType = (adapter && adapter.authType) || "";
    const defaultKeepSignedIn =
      adapter && adapter.quickSetup && typeof adapter.quickSetup.defaultKeepSignedIn === "boolean"
        ? adapter.quickSetup.defaultKeepSignedIn
        : true;
    const keepSignedIn =
      typeof keepSignedInOverride === "boolean" ? keepSignedInOverride : defaultKeepSignedIn;

    uiState.quickSetupAdapterId = adapterId;

    if (runtimeState.syncInProgress) {
      uiState.showQuickSetup = true;
      uiState.quickSetupError =
        "A sync or connection test is already running. Please wait a moment and try again.";
      panel.renderPanel();
      return null;
    }

    const settings = getSettings();
    const values = { ...rawValues };
    delete values.adapterId;
    delete values.keepSignedIn;

    const schemaFields =
      adapter && adapter.quickSetup && Array.isArray(adapter.quickSetup.fields)
        ? adapter.quickSetup.fields
        : null;

    if (values.url != null) {
      values.url = String(values.url).trim();
    }
    if (values.username != null) {
      values.username = String(values.username).trim();
    }

    if (schemaFields) {
      for (const field of schemaFields) {
        if (!field || !field.id || !field.required) continue;
        const val = values[field.id] != null ? String(values[field.id]).trim() : "";
        if (!val) {
          uiState.showQuickSetup = true;
          uiState.quickSetupError =
            adapterId === "grimmory"
              ? "Please enter your server URL, web username, and password."
              : `Please fill in ${field.label || field.id}.`;
          panel.renderPanel();
          return null;
        }
      }
    } else if (adapterId === "grimmory") {
      if (!values.url || !values.username || !values.password) {
        uiState.showQuickSetup = true;
        uiState.quickSetupError = "Please enter your server URL, web username, and password.";
        panel.renderPanel();
        return null;
      }
    }

    if (values.url) {
      let normalizedUrl = values.url.replace(/\/+$/, "");
      if (model && typeof model.normalizeBaseUrl === "function") {
        try {
          normalizedUrl = model.normalizeBaseUrl(values.url);
        } catch (err) {
          uiState.showQuickSetup = true;
          uiState.quickSetupError = err && err.message ? err.message : String(err);
          panel.renderPanel();
          return null;
        }
      }
      if (!normalizedUrl) {
        uiState.showQuickSetup = true;
        uiState.quickSetupError = "Please enter a valid server URL.";
        panel.renderPanel();
        return null;
      }
      values.url = normalizedUrl;
    }

    const nonSecretPatch = buildNonSecretSettingsPatch(adapterId, values);
    const candidateSettings = { ...settings, ...nonSecretPatch };

    if (values.url && checkInsecureHttp(values.url) && !candidateSettings.allowInsecureHttp) {
      uiState.showQuickSetup = true;
      uiState.quickSetupError =
        'Unencrypted http:// URLs are blocked for security. Use https://, or enable "Allow insecure HTTP connections" under Automatic Sync & Safety (Library Servers Only) in Settings.';
      panel.renderPanel();
      return null;
    }

    uiState.quickSetupError = "";

    if (!adapter) {
      uiState.showQuickSetup = true;
      uiState.quickSetupError = `Could not find the ${
        adapterId === "grimmory" ? "Grimmory" : adapterName
      } connection module. Try reloading the plugin.`;
      panel.renderPanel();
      return null;
    }

    if (typeof adapter.onSettingsChanged === "function") {
      try {
        adapter.onSettingsChanged();
      } catch (_) {
        // Non-fatal
      }
    }

    const allowBasicSecret = authType === "webdav";
    let sessionToPersist = null;
    let returnResults = null;

    if (typeof adapter.signIn === "function") {
      const myEpoch = runtimeState.graphEpoch;
      const controller = createAbortControllerSafe();
      runtimeState.activeAbortController = controller;
      runtimeState.syncInProgress = true;
      uiState.busy = true;
      panel.renderPanel();

      try {
        const signInCtx = {
          ...values,
          credentials: values,
          fields: values,
          settings: candidateSettings,
          fetchFn,
          logger: console,
          signal: controller ? controller.signal : undefined,
          onSessionUpdated: (next) => auth.updateSessionTokens(adapterId, next)
        };
        const res = await adapter.signIn(signInCtx);
        if (runtimeState.graphEpoch !== myEpoch) {
          uiState.showQuickSetup = true;
          uiState.quickSetupError = "Graph changed during sign-in.";
          return { ok: false, aborted: true, error: "Graph changed during sign-in." };
        }
        if (!res || res.ok === false || !res.session) {
          const errMsg =
            (res && res.error) || "Check your server address, username, and password.";
          uiState.showQuickSetup = true;
          uiState.quickSetupError = errMsg;
          return [{ adapter: adapterName, id: adapterId, ok: false, error: errMsg }];
        }
        sessionToPersist = res.session;
        returnResults = [
          {
            adapter: adapterName,
            id: adapterId,
            ok: true,
            ...(res.info && typeof res.info === "object" ? res.info : {})
          }
        ];
      } catch (err) {
        if (isAbortError(err)) {
          uiState.showQuickSetup = true;
          uiState.quickSetupError = "Sign-in cancelled.";
          return { ok: false, aborted: true, error: "Sign-in cancelled." };
        }
        const errMsg = formatErrorWithCorsHint(err, values.url || "");
        uiState.showQuickSetup = true;
        uiState.quickSetupError = errMsg;
        return [{ adapter: adapterName, id: adapterId, ok: false, error: errMsg }];
      } finally {
        if (!allowBasicSecret) {
          values.password = "";
          values.clientSecret = "";
        }
        runtimeState.syncInProgress = false;
        runtimeState.activeAbortController = null;
        uiState.busy = false;
      }
    } else {
      const candidateSession = {};
      for (const [k, v] of Object.entries(values)) {
        if (v !== undefined && v !== null && v !== "") candidateSession[k] = v;
      }
      const results = await testRemoteConnection({
        settingsOverride: candidateSettings,
        sessionOverride: { [adapterId]: candidateSession },
        adapterId,
        suppressFeedback: true
      });
      if (results === null) {
        uiState.showQuickSetup = true;
        uiState.quickSetupError =
          "A sync or connection test is already running. Please wait a moment and try again.";
        panel.renderPanel();
        return null;
      }
      if (results && results.aborted) {
        uiState.showQuickSetup = true;
        uiState.quickSetupError = results.error || "Connection test cancelled.";
        panel.renderPanel();
        return results;
      }
      const adapterResult = Array.isArray(results)
        ? results.find((r) => r && r.id === adapterId)
        : null;
      if (!adapterResult || !adapterResult.ok) {
        uiState.showQuickSetup = true;
        uiState.quickSetupError =
          (adapterResult && adapterResult.error) ||
          (results && results.error) ||
          "Check your server address, username, and password.";
        panel.renderPanel();
        return results;
      }
      sessionToPersist = candidateSession;
      returnResults = results;
    }

    auth.setSession(adapterId, sessionToPersist, {
      persist: keepSignedIn,
      allowBasicSecret
    });
    if (!allowBasicSecret) {
      values.password = "";
      values.clientSecret = "";
    }
    delete runtimeState.sessionExpiredMap[adapterId];

    if (adapterId === "grimmory" && settings && settings.grimmoryPassword) {
      nonSecretPatch.grimmoryPassword = "";
    }

    const prevPending = runtimeState.pendingSettingsPatch;
    runtimeState.pendingSettingsPatch = {
      ...(runtimeState.pendingSettingsPatch || {}),
      ...nonSecretPatch
    };
    runtimeState.selfSettingsUpdateUntil = Date.now() + 2000;
    try {
      if (api && typeof api.updateSettings === "function") {
        await api.updateSettings(nonSecretPatch);
      } else if (api) {
        api.settings = { ...(api.settings || {}), ...nonSecretPatch };
      }
    } catch (err) {
      runtimeState.pendingSettingsPatch = prevPending;
      runtimeState.selfSettingsUpdateUntil = 0;
      uiState.showQuickSetup = true;
      uiState.quickSetupError =
        err && err.message ? err.message : "Could not save plugin settings.";
      panel.renderPanel();
      return null;
    }

    uiState.selectedServerId = adapterId;
    uiState.showQuickSetup = false;
    uiState.quickSetupError = "";
    uiState.statusText = `Connected to ${adapterName}.`;
    uiState.statusLevel = "success";
    panel.renderPanel();
    return returnResults;
  }

  async function testRemoteConnection(opts = {}) {
    const panel = getPanelController();
    const settingsOverride = opts && opts.settingsOverride ? opts.settingsOverride : null;
    const sessionOverride = opts && opts.sessionOverride ? opts.sessionOverride : null;
    const targetAdapterId = opts && opts.adapterId ? String(opts.adapterId) : "";
    const suppressFeedback = Boolean(opts && opts.suppressFeedback);
    const notifyOpts = {
      fromPanel: Boolean(opts && opts.fromPanel),
      forceToast: Boolean(opts && opts.forceToast)
    };

    if (runtimeState.syncInProgress) {
      if (!suppressFeedback) {
        await notify("Reading Sync is already running.", "info", notifyOpts);
      }
      return null;
    }

    const settings = settingsOverride || getSettings();
    const resolveSession = (id) => {
      if (sessionOverride && Object.prototype.hasOwnProperty.call(sessionOverride, id)) {
        return sessionOverride[id];
      }
      return auth.getSession(id);
    };
    let remotes = registry
      .getRemoteAdapters()
      .filter((a) => Boolean(a.isConfigured(settings, resolveSession(a.id))));
    if (targetAdapterId) {
      remotes = remotes.filter((a) => a.id === targetAdapterId);
    }
    if (remotes.length === 0) {
      if (!suppressFeedback) {
        uiState.statusText = "Connect a library server on the Library Server tab first.";
        uiState.statusLevel = "warning";
        uiState.warnings = [];
        uiState.errors = [];
        panel.renderPanel();
        await notify(
          "Reading Sync: please configure a remote source first.",
          "warning",
          notifyOpts
        );
      }
      return null;
    }

    const myEpoch = runtimeState.graphEpoch;
    const controller = createAbortControllerSafe();
    runtimeState.activeAbortController = controller;
    runtimeState.syncInProgress = true;
    uiState.busy = true;
    if (!suppressFeedback) {
      uiState.statusText =
        "Testing connection to " + remotes.map((r) => r.name).join(", ") + "…";
      uiState.statusLevel = "info";
      uiState.warnings = stateStore.mergeStorageWarnings(
        collectInsecureHttpWarnings(settings, remotes)
      );
      uiState.errors = [];
    }
    panel.renderPanel();

    const collectedWarnings = suppressFeedback ? [] : uiState.warnings;

    try {
      const results = [];
      for (const adapter of remotes) {
        if (runtimeState.graphEpoch !== myEpoch || (controller && controller.signal.aborted)) {
          break;
        }
        const adapterSession = resolveSession(adapter.id);
        const adapterUrl =
          (adapterSession && adapterSession.baseUrl) ||
          (settings && settings[`${adapter.id}Url`]) ||
          "";
        try {
          const onSessionUpdated = (next) => auth.updateSessionTokens(adapter.id, next);
          let info;
          if (typeof adapter.testConnection === "function") {
            info = await adapter.testConnection({
              settings,
              session: adapterSession,
              onSessionUpdated,
              fetchFn,
              logger: console,
              signal: controller ? controller.signal : undefined
            });
          } else {
            const payloads = await adapter.fetch({
              settings,
              session: adapterSession,
              onSessionUpdated,
              fetchFn,
              logger: console,
              signal: controller ? controller.signal : undefined
            });
            const entryCount = (payloads || []).reduce(
              (sum, p) => sum + (Array.isArray(p && p.entries) ? p.entries.length : 0),
              0
            );
            info = { ok: true, bookCount: (payloads || []).length, entryCount };
          }
          if (info && info.ok !== false) {
            delete runtimeState.sessionExpiredMap[adapter.id];
          } else if (info && isSessionExpiredError(info)) {
            runtimeState.sessionExpiredMap[adapter.id] = true;
          }
          if (info && info.insecureHttp) {
            const warn = `${adapter.name}: Connected over unencrypted http://. Use https:// for security.`;
            if (!collectedWarnings.includes(warn)) {
              collectedWarnings.push(warn);
            }
          }
          results.push({
            adapter: adapter.name,
            id: adapter.id,
            emptyHint: adapter.emptyHint || "",
            ...info
          });
        } catch (err) {
          if (isAbortError(err)) {
            if (!suppressFeedback) {
              uiState.statusText = "Connection test cancelled.";
              uiState.statusLevel = "warning";
            }
            return { ok: false, aborted: true, error: "Connection test cancelled." };
          }
          if (isSessionExpiredError(err)) {
            runtimeState.sessionExpiredMap[adapter.id] = true;
          }
          const msg =
            err && err.message
              ? formatErrorWithCorsHint(err, adapterUrl)
              : isSessionExpiredError(err)
                ? getSessionExpiredFallbackMsg(adapter)
                : formatErrorWithCorsHint(err, adapterUrl);
          results.push({
            adapter: adapter.name,
            id: adapter.id,
            ok: false,
            code: err && err.code ? err.code : undefined,
            error: msg
          });
        }
      }

      if (runtimeState.graphEpoch !== myEpoch) {
        return { ok: false, aborted: true, error: "Graph changed during connection test." };
      }

      const succeeded = results.filter((r) => r.ok);
      const failed = results.filter((r) => !r.ok);
      const totalEntries = succeeded.reduce((sum, r) => sum + (Number(r.entryCount) || 0), 0);
      const perAdapterSummary = results.map((r) => {
        if (!r.ok) return `${r.adapter}: failed (${r.error})`;
        return `${r.adapter}: ${r.entryCount} highlight${r.entryCount === 1 ? "" : "s"}/note${
          r.entryCount === 1 ? "" : "s"
        } across ${r.bookCount} book${r.bookCount === 1 ? "" : "s"}`;
      });

      if (succeeded.length === 0) {
        if (!suppressFeedback) {
          const msg = failed[0] ? failed[0].error : "Connection failed.";
          uiState.errors = failed.map((r) => `${r.adapter}: ${r.error}`);
          uiState.statusText = "Connection failed.";
          uiState.statusLevel = "error";
          uiState.lastSummary = perAdapterSummary.join(" · ");
          await notify(`Reading Sync connection failed: ${msg}`, "error", notifyOpts);
        }
        return results;
      }

      if (suppressFeedback && failed.length > 0) {
        return results;
      }

      uiState.errors = failed.map((r) => `${r.adapter}: ${r.error}`);
      if (suppressFeedback) {
        uiState.warnings = collectedWarnings;
      }

      const hasWarnings = failed.length > 0 || uiState.warnings.length > 0;
      const connectedNames = succeeded.map((r) => r.adapter).join(", ");
      const msg =
        succeeded.length === 1 && failed.length === 0
          ? `Connected to ${succeeded[0].adapter} — found ${succeeded[0].entryCount} highlight${
              succeeded[0].entryCount === 1 ? "" : "s"
            }/note${succeeded[0].entryCount === 1 ? "" : "s"} across ${succeeded[0].bookCount} book${
              succeeded[0].bookCount === 1 ? "" : "s"
            }.`
          : `Connected to ${connectedNames} (${succeeded.length}/${results.length} succeeded).`;

      uiState.statusText = msg;
      uiState.statusLevel = hasWarnings ? "warning" : totalEntries === 0 ? "info" : "success";
      uiState.lastSummary =
        totalEntries === 0 && failed.length === 0
          ? getRemoteEmptyHint(succeeded)
          : `${perAdapterSummary.join(" · ")} · Checked at ${new Date().toLocaleTimeString()}`;

      if (!suppressFeedback) {
        await notify(
          `Reading Sync: ${msg}${hasWarnings && failed.length > 0 ? " " + failed[0].error : ""}`,
          hasWarnings ? "warning" : totalEntries === 0 ? "info" : "success",
          notifyOpts
        );
      }
      return results;
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      if (!suppressFeedback) {
        uiState.statusText = isAbortError(err)
          ? "Connection test cancelled."
          : "Connection failed.";
        uiState.statusLevel = isAbortError(err) ? "warning" : "error";
        uiState.lastSummary = msg;
        uiState.errors = isAbortError(err) ? [] : [msg];
        await notify(
          `Reading Sync connection failed: ${msg}`,
          isAbortError(err) ? "warning" : "error",
          notifyOpts
        );
      }
      return { ok: false, error: msg };
    } finally {
      runtimeState.syncInProgress = false;
      runtimeState.activeAbortController = null;
      uiState.busy = false;
      panel.renderPanel();
    }
  }

  async function runRemoteSync(opts = {}) {
    const panel = getPanelController();
    const isSilent = Boolean(opts && opts.silent);
    const isDryRun = Boolean(opts && opts.dryRun);
    const isFullResync = Boolean(opts && opts.fullResync);
    const providedPrefetchedState =
      opts && opts.prefetchedState && typeof opts.prefetchedState === "object"
        ? opts.prefetchedState
        : null;
    const hasExplicitSelectedIds = Boolean(opts && Array.isArray(opts.selectedBookIds));
    const explicitSelectedIds = hasExplicitSelectedIds ? opts.selectedBookIds : null;
    const targetAdapterId = opts && opts.adapterId ? String(opts.adapterId) : "";
    const notifyOpts = {
      fromPanel: Boolean(opts && opts.fromPanel),
      forceToast: Boolean(opts && opts.forceToast)
    };

    if (isSilent) {
      const allowed = await scheduler.checkTargetGraphGuard(true);
      if (!allowed) return null;
    }

    if (runtimeState.syncInProgress) {
      if (!isSilent) await notify("Reading Sync is already running.", "info", notifyOpts);
      return null;
    }

    if (needsLegacyGrimmoryMigration()) {
      runtimeState.syncInProgress = true;
      try {
        await maybeMigrateLegacyGrimmoryPassword();
      } finally {
        runtimeState.syncInProgress = false;
      }
    }

    const settings = getSettings();
    let remotes = registry
      .getRemoteAdapters()
      .filter((a) => Boolean(a.isConfigured(settings, auth.getSession(a.id))));
    if (targetAdapterId) {
      remotes = remotes.filter((a) => a.id === targetAdapterId);
    }

    if (remotes.length === 0) {
      uiState.statusText = "Connect a library server on the Library Server tab first.";
      uiState.statusLevel = "warning";
      panel.renderPanel();
      if (!isSilent) {
        await notify(
          "Reading Sync: please configure a remote source first.",
          "warning",
          notifyOpts
        );
      }
      return null;
    }

    const myEpoch = runtimeState.graphEpoch;
    const controller = createAbortControllerSafe();
    runtimeState.activeAbortController = controller;
    const shouldAbort = () =>
      runtimeState.graphEpoch !== myEpoch || Boolean(controller && controller.signal.aborted);

    if (isDryRun || !providedPrefetchedState) {
      clearPendingPreviewCache();
    }

    runtimeState.syncInProgress = true;
    uiState.busy = true;
    uiState.warnings = stateStore.mergeStorageWarnings(
      collectInsecureHttpWarnings(settings, remotes)
    );
    uiState.errors = [];
    uiState.statusLevel = "info";
    uiState.statusText =
      (isDryRun
        ? "Previewing sync from "
        : isFullResync
          ? "Running full resync from "
          : "Syncing from ") +
      remotes.map((r) => r.name).join(", ") +
      "…";
    panel.renderPanel();

    const combined = {
      dryRun: isDryRun,
      booksProcessed: 0,
      added: 0,
      updated: 0,
      unchanged: 0,
      skippedLocalEdit: 0,
      skippedDeleted: 0,
      syncedEntryIds: [],
      createdBlocks: [],
      createdBlocksTotal: 0,
      fetchedEntries: 0,
      aborted: false,
      syncedBooks: [],
      sampleNotes: [],
      schemaReport: null,
      warnings: [...uiState.warnings],
      errors: []
    };

    const pendingCursors = {};
    const onProgress = panel.createProgressHandler(isDryRun ? "Previewing" : "Syncing");
    let succeededAdapters = 0;
    let cachedDryRunPrefetch = null;
    const ignoredBookIds = Array.from(stateStore.getIgnoredBookIdSet());
    const tombstoneIds = stateStore.getTombstoneSetForSettings(settings);

    try {
      for (const adapter of remotes) {
        if (shouldAbort()) {
          combined.aborted = true;
          break;
        }
        const adapterSession = auth.getSession(adapter.id);
        const adapterUrl =
          (adapterSession && adapterSession.baseUrl) ||
          (settings && settings[`${adapter.id}Url`]) ||
          "";
        try {
          panel.updateStatusInPlace(
            `${isDryRun ? "Fetching preview from" : "Fetching from"} ${adapter.name}…`,
            "info"
          );
          const existingCursor = !isFullResync ? stateStore.getCursor(adapter.id) : undefined;
          const fetchResult = await adapter.fetch({
            settings,
            session: adapterSession,
            onSessionUpdated: (next) => auth.updateSessionTokens(adapter.id, next),
            fetchFn,
            logger: console,
            signal: controller ? controller.signal : undefined,
            cursor: existingCursor,
            since: existingCursor,
            returnEnvelope: true,
            fullResync: isFullResync
          });
          if (shouldAbort()) {
            combined.aborted = true;
            break;
          }
          delete runtimeState.sessionExpiredMap[adapter.id];
          let payloads;
          let nextCursor = null;
          let envelopeWarnings = [];
          if (Array.isArray(fetchResult)) {
            payloads = fetchResult;
          } else if (fetchResult && typeof fetchResult === "object") {
            payloads = Array.isArray(fetchResult.payloads) ? fetchResult.payloads : [];
            if (typeof fetchResult.nextCursor === "string" && fetchResult.nextCursor.trim()) {
              nextCursor = fetchResult.nextCursor.trim();
            }
            if (Array.isArray(fetchResult.warnings)) {
              envelopeWarnings = fetchResult.warnings;
            }
          } else {
            payloads = [];
          }
          for (let i = 0; i < envelopeWarnings.length; i++) {
            const w = String(envelopeWarnings[i] || "").trim();
            if (w && !combined.warnings.includes(w)) {
              combined.warnings.push(w);
            }
          }
          for (let i = 0; i < payloads.length; i++) {
            const p = payloads[i];
            combined.fetchedEntries += Array.isArray(p && p.entries) ? p.entries.length : 0;
          }
          const stats = await engine.syncPayloads(api, payloads, settings, {
            dryRun: isDryRun,
            shouldAbort,
            onProgress,
            selectedBookIds: !isDryRun && hasExplicitSelectedIds ? explicitSelectedIds : undefined,
            ignoredBookIds: ignoredBookIds.length > 0 ? ignoredBookIds : undefined,
            tombstoneSyncIds: tombstoneIds || undefined,
            prefetchedState:
              !isDryRun && remotes.length === 1 && providedPrefetchedState
                ? providedPrefetchedState
                : undefined
          });
          succeededAdapters++;
          if (isDryRun && remotes.length === 1 && stats && stats.prefetchedState) {
            cachedDryRunPrefetch = stats.prefetchedState;
          }
          combined.booksProcessed += stats.booksProcessed || 0;
          combined.added += stats.added || 0;
          combined.updated += stats.updated || 0;
          combined.unchanged += stats.unchanged || 0;
          combined.skippedLocalEdit += stats.skippedLocalEdit || 0;
          combined.skippedDeleted += stats.skippedDeleted || 0;
          if (Array.isArray(stats.syncedEntryIds) && stats.syncedEntryIds.length > 0) {
            appendAll(combined.syncedEntryIds, stats.syncedEntryIds);
          }
          if (Array.isArray(stats.createdBlocks) && stats.createdBlocks.length > 0) {
            const remaining = MAX_CREATED_BLOCKS - combined.createdBlocks.length;
            if (remaining > 0) {
              const limit = Math.min(remaining, stats.createdBlocks.length);
              for (let i = 0; i < limit; i++) {
                combined.createdBlocks.push(stats.createdBlocks[i]);
              }
            }
          }
          if (
            Number.isFinite(Number(stats.createdBlocksTotal)) &&
            Number(stats.createdBlocksTotal) > 0
          ) {
            combined.createdBlocksTotal += Number(stats.createdBlocksTotal);
          } else if (Array.isArray(stats.createdBlocks)) {
            combined.createdBlocksTotal += stats.createdBlocks.length;
          }
          if (stats.aborted) combined.aborted = true;
          if (stats.schemaReport && !combined.schemaReport) {
            combined.schemaReport = stats.schemaReport;
          }
          if (Array.isArray(stats.syncedBooks) && stats.syncedBooks.length > 0) {
            appendAll(combined.syncedBooks, stats.syncedBooks);
          }
          if (
            Array.isArray(stats.sampleNotes) &&
            stats.sampleNotes.length > 0 &&
            combined.sampleNotes.length < 3
          ) {
            appendAll(
              combined.sampleNotes,
              stats.sampleNotes.slice(0, 3 - combined.sampleNotes.length)
            );
          }
          if (Array.isArray(stats.warnings)) {
            for (const w of stats.warnings) {
              if (!combined.warnings.includes(w)) combined.warnings.push(w);
            }
          }
          const adapterHadErrors = Array.isArray(stats.errors) && stats.errors.length > 0;
          if (adapterHadErrors) {
            appendAll(combined.errors, stats.errors);
          } else if (!isDryRun && !stats.aborted && nextCursor) {
            let allNonIgnoredSelected = true;
            if (hasExplicitSelectedIds) {
              const selectedSet = new Set(
                explicitSelectedIds.map((id) => normalizeBookId(id)).filter(Boolean)
              );
              const ignoredSet = new Set(ignoredBookIds);
              for (const p of payloads || []) {
                const extId = normalizeBookId(p && p.book && p.book.externalBookId);
                if (!extId || ignoredSet.has(extId)) continue;
                if (!selectedSet.has(extId)) {
                  allNonIgnoredSelected = false;
                  break;
                }
              }
            }
            if (allNonIgnoredSelected) {
              pendingCursors[adapter.id] = nextCursor;
            }
          }
        } catch (err) {
          if (isAbortError(err) || shouldAbort()) {
            combined.aborted = true;
            break;
          }
          if (isSessionExpiredError(err)) {
            runtimeState.sessionExpiredMap[adapter.id] = true;
          }
          combined.errors.push(
            `${adapter.name}: ${
              err && err.message
                ? formatErrorWithCorsHint(err, adapterUrl)
                : isSessionExpiredError(err)
                  ? getSessionExpiredFallbackMsg(adapter)
                  : formatErrorWithCorsHint(err, adapterUrl)
            }`
          );
        }
      }

      if (runtimeState.graphEpoch !== myEpoch) {
        combined.aborted = true;
        clearPendingPreviewCache();
        uiState.statusText = "Sync cancelled because the graph changed.";
        uiState.statusLevel = "warning";
        return combined;
      }

      uiState.warnings = stateStore.mergeStorageWarnings(combined.warnings);
      uiState.errors = combined.errors;

      if (combined.aborted) {
        clearPendingPreviewCache();
        uiState.statusText = "Sync cancelled.";
        uiState.statusLevel = "warning";
        if (!isSilent) await notify("Reading Sync cancelled.", "warning", notifyOpts);
        return combined;
      }

      if (isDryRun) {
        runtimeState.pendingFilePayloads = null;
        if (succeededAdapters === 0 && combined.errors.length > 0) {
          clearPendingPreviewCache();
          uiState.preview = null;
          runtimeState.selectedBookIds = new Set();
          uiState.statusText = "Preview failed.";
          uiState.statusLevel = "error";
          uiState.lastSummary = combined.errors[0];
          if (!isSilent) {
            await notify(
              `Reading Sync preview failed: ${combined.errors[0]}`,
              "error",
              notifyOpts
            );
          }
          return combined;
        }

        if (cachedDryRunPrefetch) {
          runtimeState.pendingPreviewCache = {
            prefetchedState: cachedDryRunPrefetch,
            graphEpoch: myEpoch,
            settingsHash: computeSettingsHash(settings),
            sourceType: "remote",
            adapterId: targetAdapterId || (remotes[0] && remotes[0].id) || ""
          };
        }

        if (combined.fetchedEntries === 0) {
          const hint = getRemoteEmptyHint(remotes);
          if (combined.booksProcessed === 0) {
            combined.schemaReport = await resolveEmptySchemaReport(settings);
          }
          const remoteSourceLabel = remotes.map((r) => `${r.name} Server`).join(", ");
          uiState.lastSummary = hint;
          uiState.preview = panel.buildPreviewState(combined, {
            sourceType: "remote",
            sourceLabel: remoteSourceLabel,
            adapterId: targetAdapterId || undefined,
            emptyHint: hint
          });
          uiState.statusText = "Preview ready — 0 highlights/notes found on server.";
          uiState.statusLevel =
            combined.errors.length > 0 || combined.warnings.length > 0 ? "warning" : "info";
          if (!isSilent) {
            await notify(
              `Reading Sync: ${uiState.statusText} ${hint}`,
              uiState.statusLevel,
              notifyOpts
            );
          }
          return combined;
        }

        const remoteSourceLabel = remotes.map((r) => `${r.name} Server`).join(", ");
        uiState.preview = panel.buildPreviewState(combined, {
          sourceType: "remote",
          sourceLabel: remoteSourceLabel,
          adapterId: targetAdapterId || undefined
        });
        uiState.statusText = `Preview ready — ${combined.added} new, ${
          combined.updated
        } updated across ${combined.booksProcessed} book${
          combined.booksProcessed === 1 ? "" : "s"
        }.`;
        uiState.statusLevel =
          combined.errors.length > 0 || combined.warnings.length > 0 ? "warning" : "info";
        if (!isSilent) {
          await notify(`Reading Sync: ${uiState.statusText}`, uiState.statusLevel, notifyOpts);
        }
        return combined;
      }

      uiState.preview = null;
      runtimeState.pendingFilePayloads = null;
      clearPendingPreviewCache();
      runtimeState.selectedBookIds = new Set();

      if (succeededAdapters === 0 && combined.errors.length > 0) {
        if (isSilent) {
          scheduler.recordAutoSyncFailure();
        }
      } else if (succeededAdapters > 0 && combined.errors.length === 0) {
        scheduler.recordAutoSyncSuccess();
      }

      stateStore.applyPendingCursors(pendingCursors);
      if (stateStore.recordTombstones(combined.syncedEntryIds)) {
        stateStore.saveTombstones();
      }

      const manifest = stateStore.buildHistoryManifest(combined);
      const sourceLabel = remotes.map((r) => r.name).join(", ");
      stateStore.recordSyncHistory({
        source: sourceLabel,
        added: combined.added,
        updated: combined.updated,
        unchanged: combined.unchanged,
        skippedLocalEdit: combined.skippedLocalEdit,
        skippedDeleted: combined.skippedDeleted,
        bookCount: combined.booksProcessed,
        ok: combined.errors.length === 0,
        error: combined.errors.length > 0 ? combined.errors[0] : undefined,
        ...(manifest || {})
      });

      if (combined.errors.length === 0 && combined.fetchedEntries === 0) {
        const hint = getRemoteEmptyHint(remotes);
        uiState.statusText = "Connected — 0 highlights/notes found on server.";
        uiState.statusLevel = combined.warnings.length > 0 ? "warning" : "info";
        uiState.lastSummary = hint;
        if (!isSilent && succeededAdapters > 0) {
          stateStore.setHasCompletedManualSync(true);
        }
        stateStore.savePersistedState();
        combined.warnings = stateStore.mergeStorageWarnings(combined.warnings);
        uiState.warnings = combined.warnings;
        if (!isSilent) {
          await notify(
            `Reading Sync: Connected to ${sourceLabel}, but found 0 highlights/notes on the server. ${hint}`,
            uiState.statusLevel,
            notifyOpts
          );
        }
        return combined;
      }

      const timeStr = new Date().toLocaleTimeString();
      const summary = formatStats("Synced", combined);
      const bookTitlesHint = formatBookTitlesHint(combined.syncedBooks, 3);
      const toastDetails =
        combined.added > 0 || combined.updated > 0
          ? `${combined.added > 0 ? `${combined.added} new` : ""}${
              combined.added > 0 && combined.updated > 0 ? ", " : ""
            }${combined.updated > 0 ? `${combined.updated} updated` : ""}${
              bookTitlesHint ? ` in ${bookTitlesHint}` : ""
            }`
          : summary;

      uiState.lastSyncedAt = timeStr;
      uiState.lastSummary =
        combined.errors.length > 0
          ? `${summary} — ${combined.errors[0]}`
          : `${summary} · ${timeStr}`;
      if (!isSilent && succeededAdapters > 0 && combined.errors.length === 0) {
        stateStore.setHasCompletedManualSync(true);
      }
      stateStore.recordSyncedBooks(combined.syncedBooks);
      stateStore.savePersistedState();
      combined.warnings = stateStore.mergeStorageWarnings(combined.warnings);
      uiState.warnings = combined.warnings;

      if (combined.errors.length > 0) {
        uiState.statusText = "Completed with warnings.";
        uiState.statusLevel = "warning";
        await notify(`Reading Sync: ${summary}. ${combined.errors[0]}`, "warning", notifyOpts);
      } else {
        uiState.statusText = "Sync complete.";
        uiState.statusLevel = uiState.warnings.length > 0 ? "warning" : "success";
        if (!isSilent || combined.added > 0 || combined.updated > 0) {
          await notify(`Reading Sync — ${toastDetails}`, uiState.statusLevel, notifyOpts);
        }
      }
      return combined;
    } finally {
      runtimeState.syncInProgress = false;
      runtimeState.activeAbortController = null;
      uiState.busy = false;
      panel.renderPanel();
    }
  }

  async function syncCurrentBook(opts = {}) {
    const panel = getPanelController();
    const notifyOpts = {
      fromPanel: Boolean(opts && opts.fromPanel),
      forceToast: Boolean(opts && opts.forceToast)
    };
    if (runtimeState.syncInProgress) {
      await notify("Reading Sync is already running.", "info", notifyOpts);
      return null;
    }

    const page =
      api && api.Editor && typeof api.Editor.getCurrentPage === "function"
        ? await api.Editor.getCurrentPage()
        : null;
    if (!page) {
      const msg = "Open a book page in Logseq to sync just that book.";
      uiState.statusText = msg;
      uiState.statusLevel = "info";
      panel.renderPanel();
      await notify(`Reading Sync: ${msg}`, "info", notifyOpts);
      return null;
    }

    const settings = getSettings();
    const remotes = registry
      .getRemoteAdapters()
      .filter((a) => Boolean(a.isConfigured(settings, auth.getSession(a.id))));
    if (remotes.length === 0) {
      const msg = "Configure a remote source first to sync the current book.";
      uiState.statusText = msg;
      uiState.statusLevel = "warning";
      panel.renderPanel();
      await notify(`Reading Sync: ${msg}`, "warning", notifyOpts);
      return null;
    }

    let pageProps =
      page.properties && typeof page.properties === "object" ? { ...page.properties } : {};
    if (api && api.Editor && typeof api.Editor.getPageProperties === "function") {
      try {
        const extraProps = await api.Editor.getPageProperties(page.uuid || page.name);
        if (extraProps && typeof extraProps === "object") {
          pageProps = { ...pageProps, ...extraProps };
        }
      } catch (_) {
        // Use existing page.properties
      }
    }

    const pageTitle = String(page.title || page.originalName || page.name || "").trim();
    const titleHint = pageTitle.toLowerCase();
    const syncIdHint = findPagePropValue(pageProps, [
      engine.PROP_SYNC_ID,
      "reading-sync-id",
      "readingSyncId"
    ]).toLowerCase();
    const isbnPropName = String(settings.isbnProperty || "ISBN").trim() || "ISBN";
    const rawIsbn = findPagePropValue(pageProps, [isbnPropName, "ISBN", "isbn"]);
    const isbnHint = normalizeIsbnValue(rawIsbn);

    const myEpoch = runtimeState.graphEpoch;
    const controller = createAbortControllerSafe();
    runtimeState.activeAbortController = controller;
    const shouldAbort = () =>
      runtimeState.graphEpoch !== myEpoch || Boolean(controller && controller.signal.aborted);

    runtimeState.syncInProgress = true;
    uiState.busy = true;
    uiState.warnings = stateStore.mergeStorageWarnings(
      collectInsecureHttpWarnings(settings, remotes)
    );
    uiState.errors = [];
    uiState.statusLevel = "info";
    uiState.statusText = `Looking for "${pageTitle || "current page"}"…`;
    panel.renderPanel();

    try {
      let matchedPayload = null;
      let matchedAdapter = null;
      const errors = [];

      for (const adapter of remotes) {
        if (shouldAbort()) break;
        const adapterSession = auth.getSession(adapter.id);
        const adapterUrl =
          (adapterSession && adapterSession.baseUrl) ||
          (settings && settings[`${adapter.id}Url`]) ||
          "";
        try {
          const fetchResult = await adapter.fetch({
            settings,
            session: adapterSession,
            onSessionUpdated: (next) => auth.updateSessionTokens(adapter.id, next),
            fetchFn,
            logger: console,
            signal: controller ? controller.signal : undefined,
            fullResync: true,
            returnEnvelope: true
          });
          const payloads = Array.isArray(fetchResult)
            ? fetchResult
            : fetchResult && Array.isArray(fetchResult.payloads)
              ? fetchResult.payloads
              : [];
          if (
            fetchResult &&
            !Array.isArray(fetchResult) &&
            Array.isArray(fetchResult.warnings)
          ) {
            uiState.warnings = stateStore.mergeStorageWarnings([
              ...uiState.warnings,
              ...fetchResult.warnings
            ]);
          }
          for (const p of payloads) {
            if (!p || !p.book) continue;
            const extId = normalizeBookId(p.book.externalBookId).toLowerCase();
            const bookIsbn = normalizeIsbnValue(p.book.isbn);
            const bookTitle = String(p.book.title || "")
              .trim()
              .toLowerCase();
            const renderedTitle =
              typeof engine.renderBookPageTitle === "function"
                ? String(engine.renderBookPageTitle(p.book, settings) || "")
                    .trim()
                    .toLowerCase()
                : bookTitle;

            const matchesId = Boolean(syncIdHint && extId && extId === syncIdHint);
            const matchesIsbn = Boolean(isbnHint && bookIsbn && bookIsbn === isbnHint);
            const matchesTitle = Boolean(
              titleHint && (bookTitle === titleHint || renderedTitle === titleHint)
            );
            if (matchesId || matchesIsbn || matchesTitle) {
              matchedPayload = p;
              matchedAdapter = adapter;
              break;
            }
          }
          if (matchedPayload) break;
        } catch (err) {
          if (isAbortError(err) || shouldAbort()) break;
          if (isSessionExpiredError(err)) {
            runtimeState.sessionExpiredMap[adapter.id] = true;
          }
          errors.push(
            `${adapter.name}: ${
              err && err.message
                ? formatErrorWithCorsHint(err, adapterUrl)
                : isSessionExpiredError(err)
                  ? getSessionExpiredFallbackMsg(adapter)
                  : formatErrorWithCorsHint(err, adapterUrl)
            }`
          );
        }
      }

      if (shouldAbort()) {
        uiState.statusText = "Sync cancelled.";
        uiState.statusLevel = "warning";
        return { aborted: true, errors };
      }

      if (!matchedPayload || !matchedAdapter) {
        const msg = `Could not find a matching book for "${
          pageTitle || "current page"
        }" in your connected sources.`;
        uiState.errors = errors;
        uiState.statusText = msg;
        uiState.statusLevel = errors.length > 0 ? "warning" : "info";
        await notify(`Reading Sync: ${msg}`, uiState.statusLevel, notifyOpts);
        return null;
      }

      const targetBookId = normalizeBookId(matchedPayload.book.externalBookId);
      const ignoredBookIds = Array.from(stateStore.getIgnoredBookIdSet());
      const tombstoneIds = stateStore.getTombstoneSetForSettings(settings);
      const stats = await engine.syncPayloads(api, [matchedPayload], settings, {
        dryRun: false,
        shouldAbort,
        onProgress: panel.createProgressHandler("Syncing"),
        selectedBookIds: targetBookId ? [targetBookId] : undefined,
        ignoredBookIds: ignoredBookIds.length > 0 ? ignoredBookIds : undefined,
        tombstoneSyncIds: tombstoneIds || undefined
      });
      stats.errors = [...errors, ...(stats.errors || [])];
      uiState.errors = stats.errors;
      if (stats.ignoredBooksCount > 0 && stats.booksProcessed === 0) {
        const bookLabel = matchedPayload.book.title || pageTitle;
        const ignoredMsg = `"${bookLabel}" is on your Ignore list. Click "Clear ignored" in Reading Sync to sync it again.`;
        uiState.statusText = ignoredMsg;
        uiState.statusLevel = stats.errors.length > 0 ? "warning" : "info";
        uiState.lastSummary = ignoredMsg;
        await notify(`Reading Sync: ${ignoredMsg}`, uiState.statusLevel, notifyOpts);
        return stats;
      }
      if (stateStore.recordTombstones(stats.syncedEntryIds)) {
        stateStore.saveTombstones();
      }
      const manifest = stateStore.buildHistoryManifest(stats);
      stateStore.recordSyncHistory({
        source: `${matchedAdapter.name} (${matchedPayload.book.title || pageTitle})`,
        added: stats.added,
        updated: stats.updated,
        unchanged: stats.unchanged,
        skippedLocalEdit: stats.skippedLocalEdit,
        skippedDeleted: stats.skippedDeleted,
        bookCount: stats.booksProcessed,
        ok: stats.errors.length === 0,
        error: stats.errors.length > 0 ? stats.errors[0] : undefined,
        ...(manifest || {})
      });
      stateStore.recordSyncedBooks(stats.syncedBooks);
      const timeStr = new Date().toLocaleTimeString();
      const summary = formatStats(`Synced "${matchedPayload.book.title || pageTitle}"`, stats);
      uiState.lastSyncedAt = timeStr;
      uiState.lastSummary = `${summary} · ${timeStr}`;
      uiState.statusText = stats.errors.length > 0 ? "Completed with warnings." : "Sync complete.";
      uiState.statusLevel = stats.errors.length > 0 ? "warning" : "success";
      stateStore.savePersistedState();
      stats.warnings = stateStore.mergeStorageWarnings([
        ...uiState.warnings,
        ...(stats.warnings || [])
      ]);
      uiState.warnings = stats.warnings;
      await notify(`Reading Sync — ${summary}`, uiState.statusLevel, notifyOpts);
      return stats;
    } finally {
      runtimeState.syncInProgress = false;
      runtimeState.activeAbortController = null;
      uiState.busy = false;
      panel.renderPanel();
    }
  }

  async function confirmPendingPreview(opts = {}) {
    const panel = getPanelController();
    const hasPreviewBooks = Boolean(
      uiState.preview &&
        Array.isArray(uiState.preview.syncedBooks) &&
        uiState.preview.syncedBooks.length > 0
    );
    const chosenIds = hasPreviewBooks ? Array.from(runtimeState.selectedBookIds) : undefined;
    if (hasPreviewBooks && chosenIds.length === 0) {
      uiState.statusText = "No books selected to sync.";
      uiState.statusLevel = "warning";
      panel.renderPanel();
      return null;
    }
    const sourceType =
      uiState.preview && uiState.preview.sourceType === "file" ? "file" : "remote";
    const currentSettingsHash = computeSettingsHash(getSettings());
    let reusablePrefetch = null;
    const cache = runtimeState.pendingPreviewCache;
    if (
      cache &&
      cache.graphEpoch === runtimeState.graphEpoch &&
      cache.settingsHash === currentSettingsHash &&
      cache.sourceType === sourceType
    ) {
      reusablePrefetch = cache.prefetchedState;
    }
    clearPendingPreviewCache();

    if (sourceType === "file" && runtimeState.pendingFilePayloads) {
      const pending = runtimeState.pendingFilePayloads;
      return getImportPipeline().commitFilePayloads(pending, {
        ...opts,
        selectedBookIds: chosenIds,
        prefetchedState: reusablePrefetch || undefined
      });
    }
    const previewAdapterId =
      uiState.preview && uiState.preview.adapterId ? String(uiState.preview.adapterId) : undefined;
    runtimeState.pendingFilePayloads = null;
    return runRemoteSync({
      silent: false,
      dryRun: false,
      adapterId: previewAdapterId,
      selectedBookIds: chosenIds,
      prefetchedState: reusablePrefetch || undefined,
      fromPanel: Boolean(opts && opts.fromPanel),
      forceToast: Boolean(opts && opts.forceToast)
    });
  }

  return {
    needsLegacyGrimmoryMigration,
    maybeMigrateLegacyGrimmoryPassword,
    saveQuickSetup,
    signOutAdapter,
    toggleServerEnabled,
    toggleAdapterAutoSync: toggleServerEnabled,
    testRemoteConnection,
    runRemoteSync,
    syncCurrentBook,
    confirmPendingPreview
  };
}

export { createRemoteSyncController };
