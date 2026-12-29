import {
  MIN_AUTO_SYNC_MINUTES,
  MAX_AUTO_SYNC_MINUTES,
  MAX_BACKOFF_MULTIPLIER,
  STARTUP_JITTER_MIN_MS,
  STARTUP_JITTER_MAX_MS,
  SETTINGS_DEBOUNCE_MS,
  safeLogError
} from "./constants.js";

function createScheduler({ api, getSettings, runAutoSync }) {
  let startupTimer = null;
  let intervalTimer = null;
  let settingsChangeTimer = null;
  let autoSyncConsecutiveFailures = 0;
  let autoSyncSkipTicksRemaining = 0;

  function recordAutoSyncFailure() {
    autoSyncConsecutiveFailures++;
    autoSyncSkipTicksRemaining = Math.min(
      MAX_BACKOFF_MULTIPLIER,
      Math.pow(2, autoSyncConsecutiveFailures - 1)
    );
  }

  function recordAutoSyncSuccess() {
    autoSyncConsecutiveFailures = 0;
    autoSyncSkipTicksRemaining = 0;
  }

  function resetBackoff() {
    autoSyncConsecutiveFailures = 0;
    autoSyncSkipTicksRemaining = 0;
  }

  async function checkTargetGraphGuard(isAutoSync) {
    if (!isAutoSync) return true;
    const target = String(getSettings().targetGraph || "").trim();
    if (!target) return true;
    if (!api || !api.App || typeof api.App.getCurrentGraph !== "function") return true;
    try {
      const current = await api.App.getCurrentGraph();
      const name = current && current.name ? String(current.name).trim() : "";
      if (!name) return false;
      return name.toLowerCase() === target.toLowerCase();
    } catch (_) {
      return false;
    }
  }

  function clearIntervalTimer() {
    if (intervalTimer !== null) {
      clearInterval(intervalTimer);
      intervalTimer = null;
    }
  }

  function clearTimers() {
    if (startupTimer !== null) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
    clearIntervalTimer();
    if (settingsChangeTimer !== null) {
      clearTimeout(settingsChangeTimer);
      settingsChangeTimer = null;
    }
  }

  function configureSchedule() {
    clearIntervalTimer();
    const settings = getSettings();
    const rawMinutes = Number(settings.autoSyncIntervalMinutes);
    if (Number.isFinite(rawMinutes) && rawMinutes > 0) {
      const clampedMinutes = Math.min(
        MAX_AUTO_SYNC_MINUTES,
        Math.max(MIN_AUTO_SYNC_MINUTES, rawMinutes)
      );
      intervalTimer = setInterval(() => {
        if (autoSyncSkipTicksRemaining > 0) {
          autoSyncSkipTicksRemaining--;
          return;
        }
        runAutoSync().catch((e) => {
          recordAutoSyncFailure();
          safeLogError("[Reading Sync]", e);
        });
      }, clampedMinutes * 60 * 1000);
    }
  }

  function scheduleStartupSyncIfEnabled() {
    if (getSettings().autoSyncOnStartup === true) {
      const jitterMs =
        STARTUP_JITTER_MIN_MS +
        Math.floor(Math.random() * (STARTUP_JITTER_MAX_MS - STARTUP_JITTER_MIN_MS + 1));
      startupTimer = setTimeout(() => {
        startupTimer = null;
        runAutoSync().catch((e) => safeLogError("[Reading Sync]", e));
      }, jitterMs);
    }
  }

  function scheduleDebouncedSettingsSync(fn, delayMs = SETTINGS_DEBOUNCE_MS) {
    if (settingsChangeTimer !== null) {
      clearTimeout(settingsChangeTimer);
    }
    settingsChangeTimer = setTimeout(() => {
      settingsChangeTimer = null;
      fn();
    }, delayMs);
  }

  return {
    get autoSyncConsecutiveFailures() {
      return autoSyncConsecutiveFailures;
    },
    get autoSyncSkipTicksRemaining() {
      return autoSyncSkipTicksRemaining;
    },
    recordAutoSyncFailure,
    recordAutoSyncSuccess,
    resetBackoff,
    checkTargetGraphGuard,
    configureSchedule,
    scheduleStartupSyncIfEnabled,
    scheduleDebouncedSettingsSync,
    clearIntervalTimer,
    clearTimers
  };
}

export { createScheduler };
