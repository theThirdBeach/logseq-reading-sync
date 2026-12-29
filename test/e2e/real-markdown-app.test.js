import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const DIST_DIR = path.join(REPO_ROOT, "dist");
const FIXTURES_DIR = path.join(REPO_ROOT, "test", "fixtures");

const LOGSEQ_MD_BIN = process.env.LOGSEQ_MD_BIN || "";
const HAS_MD_APP = Boolean(LOGSEQ_MD_BIN && fs.existsSync(LOGSEQ_MD_BIN));

function readFixture(rel) {
  return fs.readFileSync(path.join(FIXTURES_DIR, rel), "utf8");
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = addr.port;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

async function waitFor(fn, desc, timeoutMs = 25000, intervalMs = 250) {
  const start = Date.now();
  let lastErr;
  while (Date.now() - start < timeoutMs) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for ${desc}${lastErr ? `: ${lastErr.message}` : ""}`);
}

class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method && this.eventHandlers.has(msg.method)) {
        for (const cb of this.eventHandlers.get(msg.method)) cb(msg.params);
      }
    });
  }
  on(method, cb) {
    if (!this.eventHandlers.has(method)) this.eventHandlers.set(method, []);
    this.eventHandlers.get(method).push(cb);
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression, awaitPromise = true) {
    const params = {
      expression,
      awaitPromise,
      returnByValue: true
    };
    if (this.contextId != null) {
      params.contextId = this.contextId;
    }
    const res = await this.send("Runtime.evaluate", params);
    if (res.exceptionDetails) {
      const detail =
        (res.exceptionDetails.exception && res.exceptionDetails.exception.description) ||
        res.exceptionDetails.text ||
        "CDP eval failed";
      throw new Error(`CDP eval error: ${detail}`);
    }
    return res.result ? res.result.value : undefined;
  }
  close() {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {}
    }
  }
}

async function fetchCdpTargets(cdpPort) {
  const res = await fetch(`http://127.0.0.1:${cdpPort}/json`);
  return res.json();
}

async function waitForTargets(cdpPort, predicate, timeoutMs = 50000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const targets = await fetchCdpTargets(cdpPort);
      const found = predicate(targets);
      if (found) return found;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for CDP target on port ${cdpPort}`);
}

function escapeEdnString(str) {
  return `"${String(str).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

async function launchIsolatedClassicLogseq({ homeDir, mdGraphDir, cdpPort }) {
  const logseqDotDir = path.join(homeDir, ".logseq");
  fs.mkdirSync(path.join(logseqDotDir, "config"), { recursive: true });
  fs.mkdirSync(path.join(homeDir, ".config"), { recursive: true });
  fs.mkdirSync(path.join(homeDir, ".local", "share"), { recursive: true });
  fs.mkdirSync(path.join(homeDir, ".cache"), { recursive: true });
  const userDataDir = path.join(homeDir, "electron-data");
  fs.mkdirSync(userDataDir, { recursive: true });

  const prefs = {
    theme: null,
    themes: { mode: "light", light: null, dark: null },
    externals: [DIST_DIR],
    "feature/enable-developer-mode?": true,
    "feature/enable-onboarding?": false,
    "show-release-notes?": false
  };
  fs.writeFileSync(path.join(logseqDotDir, "preferences.json"), JSON.stringify(prefs, null, 2));

  const repoUrl = `logseq_local_${mdGraphDir}`;
  const graphsEdn = `[{:graph-id "md-graph" :graph-name "md-graph" :repo ${escapeEdnString(mdGraphDir)} :path ${escapeEdnString(mdGraphDir)} :url ${escapeEdnString(repoUrl)}}]\n`;
  fs.writeFileSync(path.join(logseqDotDir, "graphs.edn"), graphsEdn, "utf8");

  const env = {
    ...process.env,
    HOME: homeDir,
    XDG_CONFIG_HOME: path.join(homeDir, ".config"),
    XDG_DATA_HOME: path.join(homeDir, ".local", "share"),
    XDG_CACHE_HOME: path.join(homeDir, ".cache"),
    ELECTRON_DISABLE_SECURITY_WARNINGS: "true"
  };

  const electronArgs = [
    `--user-data-dir=${userDataDir}`,
    `--remote-debugging-port=${cdpPort}`,
    "--no-sandbox",
    "--disable-gpu",
    "--disable-gpu-sandbox",
    "--disable-dev-shm-usage",
    "--no-first-run"
  ];
  if (!env.DISPLAY && env.WAYLAND_DISPLAY) {
    electronArgs.push("--ozone-platform=wayland");
  }

  let cmd = LOGSEQ_MD_BIN;
  let args = electronArgs;
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) {
    const xvfbCheck = spawnSync("which", ["xvfb-run"], { stdio: "ignore" });
    if (xvfbCheck.status === 0) {
      cmd = "xvfb-run";
      args = ["-a", LOGSEQ_MD_BIN, ...electronArgs];
    }
  }

  const proc = spawn(cmd, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  proc.stderr.on("data", (d) => {
    stderr += String(d);
    if (stderr.length > 8000) stderr = stderr.slice(-8000);
  });

  const stop = async () => {
    if (!proc.killed) {
      try {
        proc.kill("SIGTERM");
      } catch {}
      await new Promise((r) => {
        const t = setTimeout(() => {
          try {
            proc.kill("SIGKILL");
          } catch {}
          r();
        }, 4000);
        proc.once("exit", () => {
          clearTimeout(t);
          r();
        });
      });
    }
    spawnSync("pkill", ["-f", homeDir], { stdio: "ignore" });
  };

  return { proc, stop, getStderr: () => stderr };
}

async function attachPluginCdp(cdpPort, mainCdp, contextsByFrame) {
  // Support both in-process child frame (Page.getFrameTree) and OOPIF /json target
  const findPluginFrame = (node) => {
    if (!node) return null;
    if (node.frame) {
      const name = String(node.frame.name || "");
      const url = String(node.frame.url || "");
      if (
        name.includes("logseq-reading-sync") ||
        url.includes("logseq-reading-sync")
      ) {
        return node.frame;
      }
    }
    if (Array.isArray(node.childFrames)) {
      for (const child of node.childFrames) {
        const hit = findPluginFrame(child);
        if (hit) return hit;
      }
    }
    return null;
  };

  const resolved = await waitFor(
    async () => {
      const targets = await fetchCdpTargets(cdpPort).catch(() => []);
      const oopif = targets.find(
        (t) =>
          t.webSocketDebuggerUrl &&
          t.type !== "page" &&
          /logseq-reading-sync/i.test(`${t.url || ""} ${t.title || ""}`)
      );
      if (oopif) {
        return { kind: "target", target: oopif };
      }
      const tree = await mainCdp.send("Page.getFrameTree");
      const frame = findPluginFrame(tree && tree.frameTree);
      if (frame && contextsByFrame.has(frame.id)) {
        return { kind: "frame", contextId: contextsByFrame.get(frame.id) };
      }
      return null;
    },
    "logseq-reading-sync iframe target or execution context",
    60000,
    300
  );

  if (resolved.kind === "target") {
    const iframeSession = new CdpSession(resolved.target.webSocketDebuggerUrl);
    await iframeSession.connect();
    await iframeSession.send("Runtime.enable");
    return iframeSession;
  }

  const pluginContextId = resolved.contextId;
  return {
    contextId: pluginContextId,
    send: (method, params) => mainCdp.send(method, params),
    on: (method, cb) => mainCdp.on(method, cb),
    async eval(expression, awaitPromise = true) {
      const res = await mainCdp.send("Runtime.evaluate", {
        expression,
        contextId: pluginContextId,
        awaitPromise,
        returnByValue: true
      });
      if (res.exceptionDetails) {
        const detail =
          (res.exceptionDetails.exception && res.exceptionDetails.exception.description) ||
          res.exceptionDetails.text ||
          "CDP eval failed";
        throw new Error(`CDP eval error: ${detail}`);
      }
      return res.result ? res.result.value : undefined;
    },
    close() {}
  };
}

async function connectAndOpenMarkdownGraph(cdpPort, mdGraphDir, logErrors) {
  const mainTarget = await waitForTargets(
    cdpPort,
    (list) =>
      list.find(
        (t) =>
          t.type === "page" &&
          t.webSocketDebuggerUrl &&
          !String(t.url || "").includes("devtools://")
      ),
    60000
  );

  const mainCdp = new CdpSession(mainTarget.webSocketDebuggerUrl);
  await mainCdp.connect();

  const contextsByFrame = new Map();
  mainCdp.on("Runtime.executionContextCreated", (params) => {
    const ctx = params && params.context;
    const aux = ctx && ctx.auxData;
    if (ctx && aux && aux.isDefault && aux.frameId) {
      contextsByFrame.set(aux.frameId, ctx.id);
    }
  });
  mainCdp.on("Runtime.executionContextDestroyed", (params) => {
    const deadId = params && params.executionContextId;
    for (const [fid, cid] of contextsByFrame.entries()) {
      if (cid === deadId) contextsByFrame.delete(fid);
    }
  });
  mainCdp.on("Runtime.executionContextsCleared", () => {
    contextsByFrame.clear();
  });
  mainCdp.on("Runtime.exceptionThrown", (params) => {
    const desc =
      (params.exceptionDetails &&
        ((params.exceptionDetails.exception && params.exceptionDetails.exception.description) ||
          params.exceptionDetails.text)) ||
      JSON.stringify(params);
    logErrors.push(`EXCEPTION: ${desc}`);
  });

  await mainCdp.send("Page.enable");
  await mainCdp.send("Runtime.enable");

  // Wait for Logseq 0.10.9 frontend JS runtime to initialize
  await waitFor(
    () => mainCdp.eval("document.readyState === 'complete'"),
    "Logseq 0.10.9 document readyState complete",
    40000
  );

  // Ensure localStorage in Logseq 0.10.9 points to our isolated Markdown graph directory
  const repoUrl = `logseq_local_${mdGraphDir}`;
  const seededReload = await mainCdp.eval(`(function(){
    const desired = ${JSON.stringify(repoUrl)};
    const cur = window.localStorage.getItem('ls.current-repo') || '';
    if (cur.includes(${JSON.stringify(mdGraphDir)})) {
      return false;
    }
    window.localStorage.setItem('ls.current-repo', JSON.stringify(["~#'", desired]));
    window.localStorage.setItem('ls.repos', JSON.stringify([["^ ", "~:url", desired, "~:id", "md-graph"]]));
    window.localStorage.setItem('ls.left-sidebar-open?', JSON.stringify(["~#'", false]));
    window.location.reload();
    return true;
  })()`);

  if (seededReload) {
    await new Promise((r) => setTimeout(r, 1500));
    await waitFor(
      () => mainCdp.eval("document.readyState === 'complete'"),
      "Logseq 0.10.9 reload complete after seeding local Markdown graph",
      40000
    );
  }

  const pluginCdp = await attachPluginCdp(cdpPort, mainCdp, contextsByFrame);
  await waitFor(
    () => pluginCdp.eval("Boolean(window.logseq && window.logseq.Editor && window.logseq.App)"),
    "window.logseq ready inside Logseq 0.10.9 plugin iframe",
    35000
  );

  // Wait until Logseq 0.10.9 finishes indexing Existing Concept.md from our Markdown folder
  await waitFor(
    async () => {
      const g = await pluginCdp.eval("window.logseq.App.getCurrentGraph()");
      if (!g || !String(g.path || g.url || "").includes(mdGraphDir)) return false;
      const p = await pluginCdp.eval(`window.logseq.Editor.getPage("Existing Concept")`);
      return Boolean(p);
    },
    "Logseq 0.10.9 indexed Existing Concept.md in isolated Markdown graph",
    45000,
    400
  );

  return { mainCdp, pluginCdp };
}

async function openPanel(mainCdp, pluginCdp) {
  const alreadyOpen = await pluginCdp.eval("Boolean(document.getElementById('lrs-panel'))");
  if (alreadyOpen) return;
  await mainCdp.eval(
    `(function(){
      const btn = document.querySelector('a.lrs-toolbar-btn, [data-on-click="togglePanel"]');
      if (btn) { btn.click(); return true; }
      return false;
    })()`
  );
  await waitFor(
    () => pluginCdp.eval("Boolean(document.getElementById('lrs-panel'))"),
    "Reading Sync panel open in Logseq 0.10.9",
    15000
  );
}

async function importFileViaDropzone(pluginCdp, fileName, content) {
  await waitFor(
    () =>
      pluginCdp.eval(`(function(){
        const tabBtn = document.querySelector('[data-tab="files"], #lrs-tab-files');
        if (tabBtn) tabBtn.click();
        return Boolean(document.getElementById('lrs-dropzone'));
      })()`),
    `#lrs-dropzone visible for ${fileName}`,
    10000,
    150
  );

  const dropRes = await pluginCdp.eval(`(async function(){
    const statusEl = document.getElementById('lrs-status');
    if (statusEl) statusEl.textContent = '';
    const dz = document.getElementById('lrs-dropzone');
    if (!dz) return { ok: false, error: 'missing #lrs-dropzone' };
    const dt = new DataTransfer();
    dt.items.add(new File([${JSON.stringify(content)}], ${JSON.stringify(fileName)}, { type: 'text/plain' }));
    const evt = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
    dz.dispatchEvent(evt);
    return { ok: true };
  })()`);
  assert.equal(dropRes.ok, true, dropRes.error);

  await waitFor(
    () =>
      pluginCdp.eval(
        "Boolean(document.getElementById('lrs-preview-card') || document.getElementById('lrs-confirm-sync-btn') || (document.getElementById('lrs-status') && /error|failed|0 new|no highlights|already synced|up to date|nothing new|imported|synced/i.test(document.getElementById('lrs-status').textContent || '')))"
      ),
    `preview or auto-skip status for ${fileName}`,
    25000
  );

  const btnAction = await pluginCdp.eval(`(function(){
    const confirmBtn = document.getElementById('lrs-confirm-sync-btn');
    if (confirmBtn && !confirmBtn.disabled) { confirmBtn.click(); return 'confirm'; }
    const dismissBtn = document.getElementById('lrs-preview-dismiss-btn');
    if (dismissBtn) { dismissBtn.click(); return 'dismiss'; }
    return 'none';
  })()`);

  if (btnAction !== "none") {
    await waitFor(
      () =>
        pluginCdp.eval(
          "!document.getElementById('lrs-preview-card') && !document.getElementById('lrs-confirm-sync-btn')"
        ),
      `preview card close (${btnAction}) for ${fileName}`,
      25000
    );
  }
  await new Promise((r) => setTimeout(r, 400));
}

describe(
  "Real Classic Logseq 0.10.9 Markdown Graph App E2E",
  { skip: !HAS_MD_APP && "LOGSEQ_MD_BIN (Logseq 0.10.x) not set" },
  () => {
    let tmpRoot;
    let homeDir;
    let mdGraphDir;
    let pagesDir;
    let app;
    let mainCdp;
    let pluginCdp;
    const logErrors = [];

    before(async () => {
      if (!fs.existsSync(path.join(DIST_DIR, "index.js"))) {
        execFileSync(process.execPath, [path.join(REPO_ROOT, "scripts", "build.js")], {
          cwd: REPO_ROOT,
          stdio: "inherit"
        });
      }

      tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lrs-md-0109-"));
      // Hard guard: never touch real user home directories
      assert.notEqual(path.resolve(tmpRoot), path.resolve(os.homedir()));

      homeDir = path.join(tmpRoot, "isolated-home");
      mdGraphDir = path.join(tmpRoot, "md-graph");
      pagesDir = path.join(mdGraphDir, "pages");
      const journalsDir = path.join(mdGraphDir, "journals");
      fs.mkdirSync(path.join(mdGraphDir, "logseq"), { recursive: true });
      fs.mkdirSync(pagesDir, { recursive: true });
      fs.mkdirSync(journalsDir, { recursive: true });

      fs.writeFileSync(
        path.join(mdGraphDir, "logseq", "config.edn"),
        `{:meta/version 1\n :block-hidden-properties #{:reading-sync-id :reading-sync-hash :reading-sync-rendered-hash :reading-sync-role}}\n`,
        "utf8"
      );
      fs.writeFileSync(
        path.join(pagesDir, "Existing Concept.md"),
        "- Handwritten concept note that must never be clobbered\n\t- Nested user reflection\n",
        "utf8"
      );

      const cdpPort = await getFreePort();
      app = await launchIsolatedClassicLogseq({ homeDir, mdGraphDir, cdpPort });
      ({ mainCdp, pluginCdp } = await connectAndOpenMarkdownGraph(cdpPort, mdGraphDir, logErrors));
    });

    after(async () => {
      if (pluginCdp) pluginCdp.close();
      if (mainCdp) mainCdp.close();
      if (app) await app.stop();
      if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
    });

    it("detects classic Markdown graph mode (checkCurrentIsDbGraph falsy/absent) and opens Reading Sync panel", async () => {
      const isDb = await pluginCdp.eval(`(async function(){
        if (typeof window.logseq.App.checkCurrentIsDbGraph !== 'function') return false;
        return Boolean(await window.logseq.App.checkCurrentIsDbGraph());
      })()`);
      assert.equal(isDb, false, "Classic Logseq 0.10.9 Markdown graph must not report DB graph mode");

      await openPanel(mainCdp, pluginCdp);
      await pluginCdp.eval(`window.logseq.updateSettings({
        bookTag: "Book",
        quoteStyle: "blockquote",
        groupByChapter: true,
        sectionHeading: "Highlights",
        preserveUserEdits: true,
        skipDeletedEntries: true
      })`);
    });

    it("imports Kindle, Readest, and Normalized JSON fixtures and writes real .md files to disk while preserving Existing Concept.md", async () => {
      const collisionJson = JSON.stringify({
        schemaVersion: 1,
        payloads: [
          {
            book: {
              sourceId: "custom-md-test",
              externalBookId: "md:concept:1",
              title: "Existing Concept",
              authors: ["Grace Hopper"],
              year: "1952"
            },
            entries: [
              {
                sourceId: "custom-md-test",
                syncId: "custom-md-test:HIGHLIGHT:1",
                entryType: "HIGHLIGHT",
                text: "The most dangerous phrase in the language is, we have always done it this way.",
                note: "Keep classic Markdown compatibility rock-solid.",
                chapter: "Chapter 1: Compilers"
              }
            ]
          }
        ]
      });

      await importFileViaDropzone(pluginCdp, "My Clippings.txt", readFixture("kindle/my-clippings.txt"));
      await importFileViaDropzone(pluginCdp, "readest.md", readFixture("readest/export.md"));
      await importFileViaDropzone(pluginCdp, "reading-sync-v1.json", readFixture("generic-json/reading-sync-v1.json"));
      await importFileViaDropzone(pluginCdp, "collision.json", collisionJson);

      // Wait for Logseq 0.10.9 to flush the newly created .md files to pages/
      await waitFor(
        () => {
          const files = fs.readdirSync(pagesDir).filter((f) => f.endsWith(".md"));
          return files.length >= 4 ? files : null;
        },
        "Logseq 0.10.9 flushed synced .md pages to disk",
        25000,
        300
      );

      // 1. Existing Concept.md handwritten user note is completely untouched
      const conceptDisk = fs.readFileSync(path.join(pagesDir, "Existing Concept.md"), "utf8");
      assert.ok(
        conceptDisk.includes("Handwritten concept note that must never be clobbered"),
        `Existing Concept.md must keep handwritten notes:\n${conceptDisk}`
      );
      assert.equal(
        conceptDisk.includes("reading-sync-id::"),
        false,
        "Existing Concept.md must not be overwritten when collision policy is disambiguate"
      );

      // 2. Disambiguated Existing Concept book page + fixture book pages exist on disk with Markdown properties, blockquotes, and chapters
      const mdFiles = fs.readdirSync(pagesDir).filter((f) => f.endsWith(".md"));
      const disambiguatedFile = mdFiles.find(
        (f) => f !== "Existing Concept.md" && /Existing Concept/i.test(f)
      );
      assert.ok(
        disambiguatedFile,
        `Expected disambiguated Existing Concept .md file on disk, found: ${mdFiles.join(", ")}`
      );

      const disambiguatedContent = fs.readFileSync(path.join(pagesDir, disambiguatedFile), "utf8");
      assert.match(disambiguatedContent, /author::\s*.*Grace Hopper/i);
      assert.match(disambiguatedContent, /reading-sync-id::\s*custom-md-test:HIGHLIGHT:1/);
      assert.match(disambiguatedContent, /reading-sync-hash::\s*[0-9a-f]{16}/);
      assert.ok(
        disambiguatedContent.includes("> The most dangerous phrase in the language"),
        `Expected Markdown blockquote in ${disambiguatedFile}:\n${disambiguatedContent}`
      );
      assert.ok(
        disambiguatedContent.includes("Chapter 1: Compilers"),
        `Expected chapter heading in ${disambiguatedFile}:\n${disambiguatedContent}`
      );

      const atomicFile = mdFiles.find((f) => /Atomic Habits/i.test(f));
      assert.ok(atomicFile, `Expected Atomic Habits .md file on disk, found: ${mdFiles.join(", ")}`);
      const atomicContent = fs.readFileSync(path.join(pagesDir, atomicFile), "utf8");
      assert.match(atomicContent, /reading-sync-id::\s*kindle:/);
    });

    it("enforces idempotent re-sync and preserves local user edits in Markdown files on disk", async () => {
      const mdFiles = fs.readdirSync(pagesDir).filter((f) => f.endsWith(".md"));
      const atomicFile = mdFiles.find((f) => /Atomic Habits/i.test(f));
      assert.ok(atomicFile);
      const beforeResync = fs.readFileSync(path.join(pagesDir, atomicFile), "utf8");
      const idMatchesBefore = (beforeResync.match(/reading-sync-id::\s*kindle:HIGHLIGHT:/g) || []).length;
      assert.ok(idMatchesBefore >= 1);

      // Re-import identical Kindle clippings -> zero duplicate blocks on disk
      await importFileViaDropzone(pluginCdp, "My Clippings.txt", readFixture("kindle/my-clippings.txt"));
      await new Promise((r) => setTimeout(r, 600));
      const afterResync = fs.readFileSync(path.join(pagesDir, atomicFile), "utf8");
      const idMatchesAfter = (afterResync.match(/reading-sync-id::\s*kindle:HIGHLIGHT:/g) || []).length;
      assert.equal(idMatchesAfter, idMatchesBefore, "Idempotent re-import must not duplicate Markdown blocks");

      // Edit synced block in the disambiguated Existing Concept page inside Logseq 0.10.9
      const disambiguatedFile = mdFiles.find(
        (f) => f !== "Existing Concept.md" && /Existing Concept/i.test(f)
      );
      assert.ok(disambiguatedFile);
      const disambiguatedPath = path.join(pagesDir, disambiguatedFile);

      const editedUuid = await pluginCdp.eval(`(async function(){
        const pages = await window.logseq.Editor.getAllPages();
        const target = (pages || []).find(p => {
          const name = String(p.originalName || p.title || p.name || '');
          return /Existing Concept/i.test(name) && name.toLowerCase() !== 'existing concept';
        });
        if (!target) return null;
        const tree = await window.logseq.Editor.getPageBlocksTree(target.uuid || target.name);
        const flat = [];
        const walk = (nodes) => { for (const n of nodes || []) { flat.push(n); walk(n.children); } };
        walk(tree);
        const hit = flat.find(b => String(b.content || '').includes('most dangerous phrase'));
        if (!hit) return null;
        const propLines = String(hit.content || '')
          .split('\\n')
          .filter(line => /^reading-sync-[a-z-]+::/i.test(line.trim()))
          .join('\\n');
        const nextContent = propLines
          ? '> USER LOCAL MARKDOWN EDIT IN LOGSEQ 0.10.9\\n' + propLines
          : '> USER LOCAL MARKDOWN EDIT IN LOGSEQ 0.10.9';
        await window.logseq.Editor.updateBlock(hit.uuid, nextContent);
        return hit.uuid;
      })()`);
      assert.ok(editedUuid, "Expected to find and edit synced block in Logseq 0.10.9");

      await waitFor(
        () => fs.readFileSync(disambiguatedPath, "utf8").includes("USER LOCAL MARKDOWN EDIT IN LOGSEQ 0.10.9"),
        "Logseq 0.10.9 flushed user block edit to .md file",
        15000,
        250
      );

      // Import mutated upstream text for the same syncId -> local Markdown edit must survive untouched
      const mutatedJson = JSON.stringify({
        schemaVersion: 1,
        payloads: [
          {
            book: {
              sourceId: "custom-md-test",
              externalBookId: "md:concept:1",
              title: "Existing Concept",
              authors: ["Grace Hopper"],
              year: "1952"
            },
            entries: [
              {
                sourceId: "custom-md-test",
                syncId: "custom-md-test:HIGHLIGHT:1",
                entryType: "HIGHLIGHT",
                text: "Upstream mutated text that must NOT overwrite local Markdown edit.",
                note: "Keep classic Markdown compatibility rock-solid.",
                chapter: "Chapter 1: Compilers"
              }
            ]
          }
        ]
      });
      await importFileViaDropzone(pluginCdp, "collision-mutated.json", mutatedJson);
      await new Promise((r) => setTimeout(r, 600));

      const afterMutatedSync = fs.readFileSync(disambiguatedPath, "utf8");
      assert.ok(
        afterMutatedSync.includes("USER LOCAL MARKDOWN EDIT IN LOGSEQ 0.10.9"),
        `Local Markdown edit must be preserved:\n${afterMutatedSync}`
      );
      assert.equal(
        afterMutatedSync.includes("Upstream mutated text that must NOT overwrite"),
        false,
        "Mutated upstream text must not clobber user-edited Markdown block"
      );
    });

    it("completes with zero uncaught plugin exceptions", () => {
      const pluginExceptions = logErrors.filter(
        (e) => e.startsWith("EXCEPTION:") && /logseq-reading-sync|index\.js/i.test(e)
      );
      assert.deepEqual(pluginExceptions, []);
    });
  }
);
