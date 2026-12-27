/**
 * Logseq Plugin Entrypoint (bundled by esbuild into dist/index.js).
 * Imports core modules, all remote adapters, and all file adapters with
 * readwise-csv.js strictly last so specific detectors always run first.
 */

import "./model.js";
import authStore from "./auth-store.js";
import "./formatter.js";
import registry from "./adapters/registry.js";
import { redactError } from "./adapters/http.js";

// Remote adapters
import "./adapters/grimmory.js";
import "./adapters/readwise.js";
import "./adapters/kavita.js";
import "./adapters/wallabag.js";
import "./adapters/karakeep.js";
import "./adapters/webdav.js";

// File adapters (generic-json.js before readwise-csv.js; readwise-csv.js strictly last as universal fallback)
import "./adapters/kindle.js";
import "./adapters/koreader.js";
import "./adapters/kobo.js";
import "./adapters/readest.js";
import "./adapters/moonreader.js";
import "./adapters/libby.js";
import "./adapters/generic-json.js";
import "./adapters/readwise-csv.js";

import syncEngine from "./sync-engine.js";
import ui from "./ui.js";
import { createRuntime, SETTINGS_SCHEMA } from "../index.js";

if (typeof logseq !== "undefined" && typeof logseq.ready === "function") {
  logseq
    .ready(() => {
      const runtime = createRuntime({
        logseq,
        registry,
        engine: syncEngine,
        ui,
        authStore
      });
      runtime.start();
    })
    .catch((err) => console.error("[Reading Sync]", redactError(err)));
}

export { SETTINGS_SCHEMA, createRuntime };
