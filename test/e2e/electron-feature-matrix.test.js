import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import syncEngine from "../../src/sync-engine.js";
import model from "../../src/model.js";
import webdavAdapter from "../../src/adapters/webdav.js";
import "../../src/adapters/kindle.js";
import "../../src/adapters/koreader.js";
import "../../src/adapters/kobo.js";
import "../../src/adapters/readest.js";
import "../../src/adapters/moonreader.js";
import "../../src/adapters/libby.js";
import "../../src/adapters/generic-json.js";
import "../../src/adapters/readwise-csv.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const DIST_DIR = path.join(REPO_ROOT, "dist");
const FIXTURES_DIR = path.join(REPO_ROOT, "test", "fixtures");
const LOGSEQ_BIN =
  process.env.LOGSEQ_BIN ||
  "/home/tommy/.local/opt/logseq/extracted/Logseq-linux-x86_64-2.0.4/logseq";
const LOGSEQ_CLI = process.env.LOGSEQ_CLI || path.join(os.homedir(), ".local", "bin", "logseq");
const HAS_ELECTRON =
  fs.existsSync(LOGSEQ_BIN) && fs.existsSync(path.join(DIST_DIR, "index.js"));
const HAS_CLI = fs.existsSync(LOGSEQ_CLI);
const CONTAINER_NAME = "lrs-e2e-webdav";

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

function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS, PROPFIND, HEAD");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type, Depth, Accept, X-Requested-With"
  );
  res.setHeader("Access-Control-Max-Age", "600");
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => resolve(data));
  });
}

function startJsonServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      setCors(res);
      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }
      try {
        const url = new URL(req.url || "/", "http://127.0.0.1");
        const body = await readBody(req);
        await handler(req, res, url, body);
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: String(err) }));
      }
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function sendJson(res, status, obj, extraHeaders = {}) {
  res.writeHead(status, { "Content-Type": "application/json", ...extraHeaders });
  res.end(JSON.stringify(obj));
}

// ---------------------------------------------------------------------------
// Real rootless Podman Apache mod_dav WebDAV container (with Node fallback)
// ---------------------------------------------------------------------------

async function startWebDavServer(filesDir, tmpDir) {
  const port = await getFreePort();
  const user = "reader";
  const pass = "secret123";

  // Try real rootless Podman Apache httpd mod_dav container first
  const podmanCheck = spawnSync("podman", ["image", "exists", "docker.io/library/httpd:alpine"], {
    stdio: "ignore"
  });
  if (podmanCheck.status === 0) {
    try {
      spawnSync("podman", ["rm", "-f", CONTAINER_NAME], { stdio: "ignore" });
      const confDir = path.join(tmpDir, "webdav-conf");
      fs.mkdirSync(confDir, { recursive: true });
      const htpasswdOut = execFileSync(
        "podman",
        [
          "run",
          "--rm",
          "docker.io/library/httpd:alpine",
          "/usr/local/apache2/bin/htpasswd",
          "-nbB",
          user,
          pass
        ],
        { encoding: "utf8", timeout: 15000 }
      ).trim();
      fs.writeFileSync(path.join(confDir, "htpasswd"), `${htpasswdOut}\n`);

      const httpdConf = `
ServerRoot "/usr/local/apache2"
Listen 80
LoadModule mpm_event_module modules/mod_mpm_event.so
LoadModule authn_core_module modules/mod_authn_core.so
LoadModule authn_file_module modules/mod_authn_file.so
LoadModule authz_core_module modules/mod_authz_core.so
LoadModule authz_user_module modules/mod_authz_user.so
LoadModule auth_basic_module modules/mod_auth_basic.so
LoadModule unixd_module modules/mod_unixd.so
LoadModule log_config_module modules/mod_log_config.so
LoadModule alias_module modules/mod_alias.so
LoadModule mime_module modules/mod_mime.so
LoadModule headers_module modules/mod_headers.so
LoadModule rewrite_module modules/mod_rewrite.so
LoadModule dav_module modules/mod_dav.so
LoadModule dav_fs_module modules/mod_dav_fs.so
LoadModule dav_lock_module modules/mod_dav_lock.so

User daemon
Group daemon
ServerName localhost
ErrorLog /proc/self/fd/2
LogLevel warn
TypesConfig conf/mime.types
DavLockDB /tmp/DavLock

<Directory />
    AllowOverride none
    Require all denied
</Directory>

Alias /webdav "/srv/webdav"
<Directory "/srv/webdav">
    Dav On
    AllowOverride None
    RewriteEngine On
    RewriteCond %{REQUEST_METHOD} OPTIONS
    RewriteRule ^(.*)$ $1 [R=204,L]

    Header always set Access-Control-Allow-Origin "*"
    Header always set Access-Control-Allow-Methods "GET, HEAD, OPTIONS, PROPFIND"
    Header always set Access-Control-Allow-Headers "Authorization, Depth, Content-Type, Accept"
    Header always set Access-Control-Max-Age "600"

    AuthType Basic
    AuthName "Reading Sync WebDAV"
    AuthUserFile /etc/httpd-lrs/htpasswd
    <LimitExcept OPTIONS>
        Require valid-user
    </LimitExcept>
</Directory>
`;
      fs.writeFileSync(path.join(confDir, "httpd.conf"), httpdConf);

      execFileSync(
        "podman",
        [
          "run",
          "-d",
          "--rm",
          "--name",
          CONTAINER_NAME,
          "-p",
          `127.0.0.1:${port}:80`,
          "-v",
          `${filesDir}:/srv/webdav:ro,Z`,
          "-v",
          `${confDir}:/etc/httpd-lrs:ro,Z`,
          "docker.io/library/httpd:alpine",
          "httpd",
          "-D",
          "FOREGROUND",
          "-f",
          "/etc/httpd-lrs/httpd.conf"
        ],
        { encoding: "utf8", timeout: 20000 }
      );

      const baseUrl = `http://127.0.0.1:${port}/webdav`;
      const authHeader = `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
      let ready = false;
      for (let i = 0; i < 30; i++) {
        try {
          const res = await fetch(`${baseUrl}/`, {
            method: "PROPFIND",
            headers: { Authorization: authHeader, Depth: "1" }
          });
          if (res.status === 207) {
            ready = true;
            break;
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 200));
      }
      if (ready) {
        return {
          backend: "podman-apache-mod_dav",
          baseUrl,
          user,
          pass,
          async close() {
            spawnSync("podman", ["rm", "-f", CONTAINER_NAME], { stdio: "ignore" });
          }
        };
      }
      spawnSync("podman", ["rm", "-f", CONTAINER_NAME], { stdio: "ignore" });
    } catch (err) {
      spawnSync("podman", ["rm", "-f", CONTAINER_NAME], { stdio: "ignore" });
      console.warn(
        `[e2e] Podman WebDAV unavailable (${err.message}), falling back to loopback Node WebDAV`
      );
    }
  }

  // Fallback: in-process RFC-4918 WebDAV server
  const expectedAuth = `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
  const server = http.createServer((req, res) => {
    setCors(res);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.headers.authorization !== expectedAuth) {
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="Reading Sync WebDAV"' });
      res.end("Unauthorized");
      return;
    }
    const urlPath = decodeURIComponent(new URL(req.url || "/", "http://127.0.0.1").pathname);
    if (req.method === "PROPFIND") {
      const entries = fs.readdirSync(filesDir, { withFileTypes: true }).filter((e) => e.isFile());
      const itemsXml = entries
        .map((e) => {
          const st = fs.statSync(path.join(filesDir, e.name));
          return `<d:response>
            <d:href>/webdav/${encodeURIComponent(e.name)}</d:href>
            <d:propstat>
              <d:prop>
                <d:getcontentlength>${st.size}</d:getcontentlength>
                <d:getlastmodified>${st.mtime.toUTCString()}</d:getlastmodified>
              </d:prop>
              <d:status>HTTP/1.1 200 OK</d:status>
            </d:propstat>
          </d:response>`;
        })
        .join("\n");
      res.writeHead(207, { "Content-Type": "application/xml; charset=utf-8" });
      res.end(
        `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/webdav/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>${itemsXml}</d:multistatus>`
      );
      return;
    }
    if (req.method === "GET") {
      const fname = path.basename(urlPath);
      const fpath = path.join(filesDir, fname);
      if (fs.existsSync(fpath) && fs.statSync(fpath).isFile()) {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(fs.readFileSync(fpath));
        return;
      }
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    res.writeHead(405);
    res.end();
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    backend: "node-loopback-webdav",
    baseUrl: `http://127.0.0.1:${port}/webdav`,
    user,
    pass,
    async close() {
      await new Promise((r) => server.close(r));
    }
  };
}

// ---------------------------------------------------------------------------
// CDP client using native fetch + WebSocket
// ---------------------------------------------------------------------------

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

async function waitForTargets(cdpPort, predicate, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json`);
      const targets = await res.json();
      const found = predicate(targets);
      if (found) return found;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for CDP target on port ${cdpPort}`);
}

async function waitFor(fn, desc, timeoutMs = 20000, intervalMs = 200) {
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

async function launchIsolatedLogseq({ homeDir, cdpPort, graphConfig }) {
  fs.mkdirSync(path.join(homeDir, ".logseq", "config"), { recursive: true });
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
    "show-release-notes?": false,
    ...graphConfig
  };
  fs.writeFileSync(
    path.join(homeDir, ".logseq", "preferences.json"),
    JSON.stringify(prefs, null, 2)
  );

  const env = {
    ...process.env,
    HOME: homeDir,
    XDG_CONFIG_HOME: path.join(homeDir, ".config"),
    XDG_DATA_HOME: path.join(homeDir, ".local", "share"),
    XDG_CACHE_HOME: path.join(homeDir, ".cache"),
    ELECTRON_DISABLE_SECURITY_WARNINGS: "true"
  };

  const args = [
    `--user-data-dir=${userDataDir}`,
    `--remote-debugging-port=${cdpPort}`,
    "--disable-gpu-sandbox",
    "--no-first-run"
  ];
  if (!env.DISPLAY && env.WAYLAND_DISPLAY) {
    args.push("--ozone-platform=wayland");
  } else if (env.WAYLAND_DISPLAY) {
    args.push("--ozone-platform=wayland");
  }

  const proc = spawn(LOGSEQ_BIN, args, { env, stdio: ["ignore", "pipe", "pipe"] });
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
    // Kill any leftover db-worker-node processes scoped exclusively to this temp homeDir
    spawnSync("pkill", ["-f", homeDir], { stdio: "ignore" });
  };

  return { proc, stop, getStderr: () => stderr };
}

async function connectPluginIframe(cdpPort, logErrors) {
  const mainTarget = await waitForTargets(
    cdpPort,
    (list) => list.find((t) => t.type === "page" && !String(t.url || "").includes("devtools://")),
    50000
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
  mainCdp.on("Runtime.exceptionThrown", (params) => {
    const desc =
      (params.exceptionDetails &&
        ((params.exceptionDetails.exception && params.exceptionDetails.exception.description) ||
          params.exceptionDetails.text)) ||
      JSON.stringify(params);
    logErrors.push(`EXCEPTION: ${desc}`);
  });
  mainCdp.on("Runtime.consoleAPICalled", (params) => {
    if (params.type === "error") {
      const text = (params.args || []).map((a) => a.value ?? a.description ?? "").join(" ");
      logErrors.push(`CONSOLE_ERROR: ${text}`);
    }
  });

  await mainCdp.send("Page.enable");
  await mainCdp.send("Runtime.enable");

  const findPluginFrame = (node) => {
    if (!node) return null;
    if (node.frame) {
      const name = String(node.frame.name || "");
      const url = String(node.frame.url || "");
      if (
        name.includes("logseq-reading-sync") ||
        url.includes("logseq-reading-sync") ||
        url.includes("logseq-reading-sync/dist")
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

  const pluginFrame = await waitFor(
    async () => {
      const tree = await mainCdp.send("Page.getFrameTree");
      return findPluginFrame(tree && tree.frameTree);
    },
    "logseq-reading-sync child iframe",
    50000,
    300
  );

  const pluginContextId = await waitFor(
    () => contextsByFrame.get(pluginFrame.id) || null,
    "plugin iframe default execution context",
    20000,
    150
  );

  const pluginCdp = {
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

  // Wait until window.logseq is ready inside the plugin iframe
  await waitFor(
    () => pluginCdp.eval("Boolean(window.logseq && window.logseq.Editor && window.logseq.App)"),
    "window.logseq in plugin iframe",
    20000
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
    "plugin panel open",
    15000
  );
}

/**
 * Drops a file onto `#lrs-dropzone` and handles BOTH UX outcomes smoothly:
 * 1) Preview card opens (`#lrs-preview-card` with `#lrs-confirm-sync-btn` or `#lrs-preview-dismiss-btn`).
 * 2) Auto-skip when 100% of dropped entries are already synced (sets `#lrs-status` to `"already synced"` without opening a preview card).
 */
async function importFileViaInput(pluginCdp, fileName, content, { confirm = true } = {}) {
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

  const result = await pluginCdp.eval(`(async function(){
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
  assert.equal(result.ok, true, result.error);

  // Wait for preview card OR direct status update (e.g. auto-skipped already-synced file)
  await waitFor(
    () =>
      pluginCdp.eval(
        "Boolean(document.getElementById('lrs-preview-card') || document.getElementById('lrs-confirm-sync-btn') || document.getElementById('lrs-preview-dismiss-btn') || (document.getElementById('lrs-status') && /error|failed|0 new|no highlights|already synced|up to date|nothing new|imported|synced/i.test(document.getElementById('lrs-status').textContent || '')))"
      ),
    `preview/import outcome for ${fileName}`,
    25000
  );

  if (confirm) {
    const outcome = await pluginCdp.eval(`(function(){
      const confirmBtn = document.getElementById('lrs-confirm-sync-btn');
      if (confirmBtn && !confirmBtn.disabled) { confirmBtn.click(); return { action: 'confirm' }; }
      const dismissBtn = document.getElementById('lrs-preview-dismiss-btn');
      if (dismissBtn) { dismissBtn.click(); return { action: 'dismiss' }; }
      const statusText = document.getElementById('lrs-status')?.textContent || '';
      return { action: 'auto-skipped', statusText };
    })()`);

    if (outcome.action === "confirm" || outcome.action === "dismiss") {
      await waitFor(
        () =>
          pluginCdp.eval(
            "!document.getElementById('lrs-preview-card') && !document.getElementById('lrs-confirm-sync-btn')"
          ),
        `preview close (${outcome.action}) for ${fileName}`,
        25000
      );
      await new Promise((r) => setTimeout(r, 300));
    } else {
      assert.doesNotMatch(
        outcome.statusText,
        /\b(error|failed)\b/i,
        `Unexpected error importing ${fileName}: ${outcome.statusText}`
      );
    }
  }
}

// Faithful filesystem-backed Markdown graph Logseq API shim (writes real .md files)
function createDiskMarkdownLogseqApi(rootDir) {
  let nextUuid = 1;
  const pageMeta = new Map(); // uuid -> { uuid, title, name, filePath }
  const blockIndex = new Map(); // uuid -> { pageUuid, node }
  const safeFile = (title) => `${String(title).replace(/[/:*?"<>|]/g, "_")}.md`;

  const parsePropsAndBlocks = (raw) => {
    const lines = String(raw || "").replace(/\r\n/g, "\n").split("\n");
    const blocks = [];
    const stack = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      const m = line.match(/^(\t*)(?:-\s+)(.*)$/);
      if (m) {
        const level = m[1].length;
        const node = {
          uuid: `md-blk-${nextUuid++}`,
          content: m[2],
          title: m[2],
          properties: {},
          children: []
        };
        const pm = m[2].match(/^([a-zA-Z0-9_-]+)::\s*(.*)$/);
        if (pm) node.properties[pm[1]] = pm[2];
        while (stack.length > level) stack.pop();
        if (stack.length === 0) blocks.push(node);
        else stack[stack.length - 1].children.push(node);
        stack.push(node);
      } else if (stack.length > 0) {
        const cur = stack[stack.length - 1];
        const pm = line.trim().match(/^([a-zA-Z0-9_-]+)::\s*(.*)$/);
        if (pm) cur.properties[pm[1]] = pm[2];
        cur.content = `${cur.content}\n${line.trim()}`;
        cur.title = cur.content;
      } else {
        // Top-level page property line (pre-block)
        let pre = blocks[0];
        if (!pre || !pre["preBlock?"]) {
          pre = {
            uuid: `md-pre-${nextUuid++}`,
            content: "",
            title: "",
            "preBlock?": true,
            properties: {},
            children: []
          };
          blocks.unshift(pre);
        }
        const pm = line.trim().match(/^([a-zA-Z0-9_-]+)::\s*(.*)$/);
        if (pm) pre.properties[pm[1]] = pm[2];
        pre.content = pre.content ? `${pre.content}\n${line.trim()}` : line.trim();
        pre.title = pre.content;
      }
    }
    return blocks;
  };

  const serializeBlocks = (blocks) => {
    const out = [];
    const pre = blocks[0] && blocks[0]["preBlock?"] ? blocks[0] : null;
    if (pre) {
      for (const [k, v] of Object.entries(pre.properties || {})) {
        if (v !== undefined && v !== null && String(v) !== "") out.push(`${k}:: ${v}`);
      }
      if (out.length > 0) out.push("");
    }
    const writeNode = (node, depth) => {
      const indent = "\t".repeat(depth);
      const contentLines = String(node.content || "").split("\n");
      out.push(`${indent}- ${contentLines[0] || ""}`);
      for (let i = 1; i < contentLines.length; i++) {
        out.push(`${indent}  ${contentLines[i]}`);
      }
      for (const [k, v] of Object.entries(node.properties || {})) {
        const propLine = `${k}:: ${v}`;
        if (!String(node.content || "").includes(propLine)) {
          out.push(`${indent}  ${propLine}`);
        }
      }
      for (const c of node.children || []) writeNode(c, depth + 1);
    };
    for (const b of blocks) {
      if (b === pre) continue;
      writeNode(b, 0);
    }
    return `${out.join("\n")}\n`;
  };

  const loadPageTree = (uuid) => {
    const meta = pageMeta.get(uuid);
    if (!meta || !fs.existsSync(meta.filePath)) return [];
    const tree = parsePropsAndBlocks(fs.readFileSync(meta.filePath, "utf8"));
    const indexAll = (list) => {
      for (const n of list) {
        blockIndex.set(n.uuid, { pageUuid: uuid, node: n });
        indexAll(n.children || []);
      }
    };
    indexAll(tree);
    return tree;
  };

  const savePageTree = (uuid, tree) => {
    const meta = pageMeta.get(uuid);
    if (!meta) return;
    fs.writeFileSync(meta.filePath, serializeBlocks(tree), "utf8");
  };

  const syncPagesFromDisk = () => {
    for (const f of fs.readdirSync(path.join(rootDir, "pages"))) {
      if (!f.endsWith(".md")) continue;
      const title = f.replace(/\.md$/, "");
      const name = title.toLowerCase();
      const exists = Array.from(pageMeta.values()).find((p) => p.name === name);
      if (!exists) {
        const uuid = `md-pg-${nextUuid++}`;
        pageMeta.set(uuid, { uuid, title, name, filePath: path.join(rootDir, "pages", f) });
      }
    }
  };
  syncPagesFromDisk();

  const findNodeInTree = (tree, uuid) => {
    for (const n of tree) {
      if (n.uuid === uuid) return n;
      const hit = findNodeInTree(n.children || [], uuid);
      if (hit) return hit;
    }
    return null;
  };

  const findPageByAny = (nameOrUuid) => {
    syncPagesFromDisk();
    if (pageMeta.has(nameOrUuid)) return pageMeta.get(nameOrUuid);
    const low = String(nameOrUuid || "").trim().toLowerCase();
    return (
      Array.from(pageMeta.values()).find(
        (p) => p.name === low || p.title.toLowerCase() === low
      ) || null
    );
  };

  const toPageObj = (meta) => {
    if (!meta) return null;
    const tree = loadPageTree(meta.uuid);
    const props = tree[0] && tree[0]["preBlock?"] ? { ...tree[0].properties } : {};
    return {
      uuid: meta.uuid,
      title: meta.title,
      name: meta.name,
      originalName: meta.title,
      properties: props
    };
  };

  const inMemTrees = new Map(); // pageUuid -> live tree keeping stable UUIDs within test
  const getTree = (uuid) => {
    if (!inMemTrees.has(uuid)) {
      inMemTrees.set(uuid, loadPageTree(uuid));
    }
    return inMemTrees.get(uuid);
  };

  const flushTree = (uuid) => {
    const tree = getTree(uuid);
    const indexAll = (list) => {
      for (const n of list) {
        blockIndex.set(n.uuid, { pageUuid: uuid, node: n });
        indexAll(n.children || []);
      }
    };
    indexAll(tree);
    savePageTree(uuid, tree);
  };

  return {
    App: {
      async checkCurrentIsDbGraph() {
        return false;
      },
      async getCurrentGraph() {
        return { name: "md-graph", path: rootDir };
      }
    },
    Editor: {
      async getAllPages() {
        syncPagesFromDisk();
        return Array.from(pageMeta.values()).map(toPageObj);
      },
      async getPage(nameOrUuid) {
        return toPageObj(findPageByAny(nameOrUuid));
      },
      async getPageProperties(nameOrUuid) {
        const p = findPageByAny(nameOrUuid);
        if (!p) return {};
        const tree = getTree(p.uuid);
        return tree[0] && tree[0]["preBlock?"] ? { ...tree[0].properties } : {};
      },
      async getPageBlocksTree(uuid) {
        return getTree(uuid);
      },
      async getBlock(uuid, opts) {
        const hit = blockIndex.get(uuid);
        if (!hit) return null;
        return opts && opts.includeChildren ? hit.node : hit.node;
      },
      async createPage(name, properties = {}) {
        const uuid = `md-pg-${nextUuid++}`;
        const filePath = path.join(rootDir, "pages", safeFile(name));
        const meta = { uuid, title: name, name: name.toLowerCase(), filePath };
        pageMeta.set(uuid, meta);
        const pre = {
          uuid: `md-pre-${nextUuid++}`,
          content: "",
          title: "",
          "preBlock?": true,
          properties: { ...properties },
          children: []
        };
        inMemTrees.set(uuid, [pre]);
        flushTree(uuid);
        return toPageObj(meta);
      },
      async prependBlockInPage(pageUuid, content) {
        const tree = getTree(pageUuid);
        const node = {
          uuid: `md-blk-${nextUuid++}`,
          content: String(content || ""),
          title: String(content || ""),
          "preBlock?": !content,
          properties: {},
          children: []
        };
        tree.unshift(node);
        flushTree(pageUuid);
        return node;
      },
      async appendBlockInPage(pageUuid, content) {
        const tree = getTree(pageUuid);
        const node = {
          uuid: `md-blk-${nextUuid++}`,
          content: String(content || ""),
          title: String(content || ""),
          properties: {},
          children: []
        };
        tree.push(node);
        flushTree(pageUuid);
        return node;
      },
      async insertBlock(targetUuid, content, opts = {}) {
        const hit = blockIndex.get(targetUuid);
        if (!hit) return null;
        const tree = getTree(hit.pageUuid);
        const parent = findNodeInTree(tree, targetUuid);
        if (!parent) return null;
        const node = {
          uuid: `md-blk-${nextUuid++}`,
          content: String(content || ""),
          title: String(content || ""),
          properties: {},
          children: []
        };
        if (opts && opts.before) parent.children.unshift(node);
        else parent.children.push(node);
        flushTree(hit.pageUuid);
        return node;
      },
      async updateBlock(uuid, content) {
        const hit = blockIndex.get(uuid);
        if (!hit) return null;
        hit.node.content = String(content || "");
        hit.node.title = hit.node.content;
        flushTree(hit.pageUuid);
        return hit.node;
      },
      async upsertBlockProperty(uuid, key, val) {
        const meta = pageMeta.get(uuid);
        if (meta) {
          const tree = getTree(uuid);
          if (!tree[0] || !tree[0]["preBlock?"]) {
            tree.unshift({
              uuid: `md-pre-${nextUuid++}`,
              content: "",
              title: "",
              "preBlock?": true,
              properties: {},
              children: []
            });
          }
          tree[0].properties[key] = val;
          flushTree(uuid);
          return;
        }
        const hit = blockIndex.get(uuid);
        if (hit) {
          hit.node.properties[key] = val;
          flushTree(hit.pageUuid);
        }
      }
    },
    _deleteBlockFromDisk(uuid) {
      const hit = blockIndex.get(uuid);
      if (!hit) return false;
      const tree = getTree(hit.pageUuid);
      const removeRec = (list) => {
        const idx = list.findIndex((n) => n.uuid === uuid);
        if (idx >= 0) {
          list.splice(idx, 1);
          return true;
        }
        return list.some((n) => removeRec(n.children || []));
      };
      const ok = removeRec(tree);
      if (ok) {
        blockIndex.delete(uuid);
        flushTree(hit.pageUuid);
      }
      return ok;
    }
  };
}

// ---------------------------------------------------------------------------
// Granular Two-Phase E2E Feature Matrix
// ---------------------------------------------------------------------------

describe("Real Logseq 2.0.4 Electron E2E Feature Matrix", { skip: !HAS_ELECTRON && "Logseq 2.0.4 Electron or dist/ not found" }, () => {
  let tmpRoot;
  let webdav;
  let grimmorySrv;
  let kavitaSrv;
  let wallabagSrv;
  let karakeepSrv;

  const grimmoryState = {
    force401Once: true,
    entries: [
      {
        id: 5001,
        bookId: 42,
        bookTitle: "A Philosophy of Software Design",
        type: "HIGHLIGHT",
        text: "The most fundamental problem in computer science is problem decomposition.",
        note: "Core thesis",
        color: "yellow",
        chapter: "Chapter 1",
        createdAt: "2026-06-01T10:00:00Z",
        updatedAt: "2026-06-01T10:00:00Z"
      },
      {
        id: 5002,
        bookId: 42,
        bookTitle: "A Philosophy of Software Design",
        type: "HIGHLIGHT",
        text: "Working code isn't enough.",
        note: "",
        color: "blue",
        chapter: "Chapter 2",
        createdAt: "2026-06-01T11:00:00Z",
        updatedAt: "2026-06-01T11:00:00Z"
      },
      {
        id: 5003,
        bookId: 99,
        bookTitle: "Second Grimmory Book",
        type: "HIGHLIGHT",
        text: "Simplicity is prerequisite for reliability.",
        note: "Dijkstra",
        color: "green",
        chapter: "Chapter 1",
        createdAt: "2026-06-02T10:00:00Z",
        updatedAt: "2026-06-02T10:00:00Z"
      }
    ]
  };
  let kavitaForce401 = true;
  let readwiseAttempts = 0;

  before(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lrs-e2e-"));
    const webdavDir = path.join(tmpRoot, "webdav-files");
    fs.mkdirSync(webdavDir, { recursive: true });
    fs.writeFileSync(path.join(webdavDir, "My Clippings.txt"), readFixture("kindle/my-clippings.txt"));
    fs.writeFileSync(path.join(webdavDir, "koreader-export.json"), readFixture("koreader/export.json"));
    fs.writeFileSync(path.join(webdavDir, "kobo.annot"), readFixture("kobo/sample.annot"));
    fs.writeFileSync(path.join(webdavDir, "readest.json"), readFixture("readest/export.json"));

    webdav = await startWebDavServer(webdavDir, tmpRoot);
    console.log(`[e2e] WebDAV backend: ${webdav.backend} at ${webdav.baseUrl}`);

    grimmorySrv = await startJsonServer((req, res, url) => {
      if (req.method === "POST" && url.pathname === "/api/v1/auth/login") {
        return sendJson(res, 200, {
          accessToken: "grim-acc-1",
          refreshToken: "grim-ref-1",
          expiresIn: 3600
        });
      }
      if (req.method === "POST" && url.pathname === "/api/v1/auth/refresh") {
        return sendJson(res, 200, {
          accessToken: "grim-acc-2",
          refreshToken: "grim-ref-2",
          expiresIn: 3600
        });
      }
      if (req.method === "GET" && url.pathname === "/api/v1/notebook/export") {
        if (grimmoryState.force401Once && req.headers.authorization === "Bearer grim-acc-1") {
          grimmoryState.force401Once = false;
          return sendJson(res, 401, { error: "Token expired" });
        }
        return sendJson(res, 200, grimmoryState.entries);
      }
      if (req.method === "GET" && url.pathname === "/api/v1/books/batch") {
        return sendJson(res, 200, [
          {
            id: 42,
            title: "A Philosophy of Software Design",
            authors: ["John Ousterhout"],
            isbn13: "9781732102217",
            publishedDate: "2018"
          },
          {
            id: 99,
            title: "Second Grimmory Book",
            authors: ["Edsger Dijkstra"],
            publishedDate: "1975"
          }
        ]);
      }
      if (req.method === "GET" && url.pathname === "/api/v1/books") {
        return sendJson(res, 200, {
          content: [
            {
              id: 42,
              title: "A Philosophy of Software Design",
              authors: ["John Ousterhout"],
              isbn13: "9781732102217",
              publishedDate: "2018"
            }
          ],
          totalElements: 1
        });
      }
      if (url.pathname.endsWith("/notes")) return sendJson(res, 200, []);
      return sendJson(res, 404, { error: url.pathname });
    });

    kavitaSrv = await startJsonServer((req, res, url) => {
      if (url.pathname === "/api/Plugin/authenticate") {
        return sendJson(res, 200, {
          token: kavitaForce401 ? "kav-jwt-1" : "kav-jwt-2",
          username: "reader"
        });
      }
      if (url.pathname === "/api/Annotation/all-filtered") {
        if (kavitaForce401) {
          kavitaForce401 = false;
          return sendJson(res, 401, { error: "expired" });
        }
        return sendJson(res, 200, [
          {
            id: 701,
            seriesId: 10,
            libraryId: 1,
            seriesName: "Kavita Live Series",
            selectedText: "Live Kavita annotation over HTTP.",
            comment: "Re-authed cleanly",
            pageNumber: 12,
            createdUtc: "2026-06-03T10:00:00Z"
          }
        ]);
      }
      return sendJson(res, 404, {});
    });

    wallabagSrv = await startJsonServer((req, res, url) => {
      if (req.method === "POST" && url.pathname === "/oauth/v2/token") {
        return sendJson(res, 200, {
          access_token: "wb-acc-1",
          refresh_token: "wb-ref-1",
          expires_in: 3600
        });
      }
      if (url.pathname === "/api/entries.json") {
        return sendJson(res, 200, {
          page: 1,
          pages: 1,
          total: 1,
          _embedded: {
            items: [
              {
                id: 801,
                title: "Wallabag Live Essay",
                url: "https://example.com/wb-essay",
                annotations: [
                  {
                    id: 8101,
                    quote: "Wallabag live quote via OAuth2.",
                    text: "Saved annotation",
                    created_at: "2026-06-04T10:00:00Z",
                    updated_at: "2026-06-04T10:00:00Z"
                  }
                ]
              }
            ]
          }
        });
      }
      return sendJson(res, 404, {});
    });

    karakeepSrv = await startJsonServer((req, res, url) => {
      if (url.pathname === "/api/v1/highlights") {
        return sendJson(res, 200, {
          highlights: [
            {
              id: "kk-h1",
              bookmarkId: "kk-bm1",
              text: "Karakeep live highlight.",
              note: "Bookmark note",
              color: "yellow",
              createdAt: "2026-06-05T10:00:00Z"
            }
          ]
        });
      }
      if (url.pathname === "/api/v1/bookmarks/kk-bm1") {
        return sendJson(res, 200, {
          id: "kk-bm1",
          title: "Karakeep Live Article",
          content: {
            type: "link",
            url: "https://example.com/kk-article",
            title: "Karakeep Live Article"
          }
        });
      }
      return sendJson(res, 404, {});
    });
  });

  after(async () => {
    if (webdav) await webdav.close();
    for (const srv of [grimmorySrv, kavitaSrv, wallabagSrv, karakeepSrv]) {
      if (srv && srv.server) await new Promise((r) => srv.server.close(r));
    }
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
    spawnSync("podman", ["rm", "-f", CONTAINER_NAME], { stdio: "ignore" });
  });

  // -------------------------------------------------------------------------
  // Phase A: Real Logseq 2.0.4 Electron DB Graph (single shared Electron app)
  // -------------------------------------------------------------------------

  describe("Phase A: Real Logseq 2.0.4 Electron DB Graph", () => {
    let app;
    let mainCdp;
    let pluginCdp;
    const logErrors = [];

    const quickSignIn = async (adapterId, fields) => {
      await pluginCdp.eval(`(async function(){
        const tab = document.querySelector('[data-tab="server"], #lrs-tab-server');
        if (tab) tab.click();
        await new Promise(r => setTimeout(r, 120));
        const picker = document.getElementById('lrs-server-picker');
        if (picker) {
          picker.value = ${JSON.stringify(adapterId)};
          picker.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise(r => setTimeout(r, 120));
        }
        const openBtn = document.getElementById('lrs-open-setup-btn');
        if (openBtn) openBtn.click();
        await new Promise(r => setTimeout(r, 120));
        const map = ${JSON.stringify(fields)};
        for (const [k, v] of Object.entries(map)) {
          const el = document.getElementById('lrs-setup-field-' + k) || document.querySelector('[data-setup-field="' + k + '"]');
          if (el) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }
        }
        const form = document.getElementById('lrs-setup-form');
        if (form) form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      })()`);
      await waitFor(
        () => pluginCdp.eval(`Boolean(document.querySelector('[data-remote-sync-id="${adapterId}"]'))`),
        `sign-in for ${adapterId}`,
        20000
      );
    };

    const runRemoteSyncButton = async (adapterId) => {
      await pluginCdp.eval(`(function(){
        const tab = document.querySelector('[data-tab="server"], #lrs-tab-server');
        if (tab) tab.click();
        const btn = document.querySelector('[data-remote-sync-id="${adapterId}"]');
        if (!btn) throw new Error('Missing remote sync button for ${adapterId}');
        btn.click();
      })()`);
      await waitFor(
        () =>
          pluginCdp.eval(
            `!document.querySelector('[data-remote-sync-id="${adapterId}"]') || !document.querySelector('[data-remote-sync-id="${adapterId}"]').disabled`
          ),
        `sync complete for ${adapterId}`,
        25000
      );
      await new Promise((r) => setTimeout(r, 400));
    };

    before(async () => {
      const homeDir = path.join(tmpRoot, "db-home");
      const dbRoot = path.join(homeDir, "logseq");
      fs.mkdirSync(dbRoot, { recursive: true });
      if (HAS_CLI) {
        execFileSync(
          LOGSEQ_CLI,
          ["graph", "create", "--root-dir", dbRoot, "--graph", "lrs-e2e-db", "-o", "json"],
          { stdio: "ignore" }
        );
      }
      const cdpPort = await getFreePort();
      app = await launchIsolatedLogseq({
        homeDir,
        cdpPort,
        graphConfig: {
          "last-graph-name": "lrs-e2e-db"
        }
      });
      ({ mainCdp, pluginCdp } = await connectPluginIframe(cdpPort, logErrors));

      // Intercept https://readwise.io/* in Chromium via CDP Fetch to exercise real readwise.js
      await pluginCdp.send("Fetch.enable", {
        patterns: [{ urlPattern: "https://readwise.io/*", requestStage: "Request" }]
      });
      pluginCdp.on("Fetch.requestPaused", async (params) => {
        const { requestId, request } = params;
        const u = new URL(request.url);
        if (request.method === "OPTIONS") {
          await pluginCdp.send("Fetch.fulfillRequest", {
            requestId,
            responseCode: 204,
            responseHeaders: [
              { name: "Access-Control-Allow-Origin", value: "*" },
              { name: "Access-Control-Allow-Headers", value: "Authorization, Content-Type" }
            ],
            body: ""
          });
          return;
        }
        if (u.pathname === "/api/v2/auth/") {
          await pluginCdp.send("Fetch.fulfillRequest", {
            requestId,
            responseCode: 204,
            responseHeaders: [{ name: "Access-Control-Allow-Origin", value: "*" }],
            body: ""
          });
          return;
        }
        if (u.pathname === "/api/v2/export/") {
          readwiseAttempts++;
          if (readwiseAttempts === 1) {
            await pluginCdp.send("Fetch.fulfillRequest", {
              requestId,
              responseCode: 429,
              responseHeaders: [
                { name: "Access-Control-Allow-Origin", value: "*" },
                { name: "Retry-After", value: "0" }
              ],
              body: ""
            });
            return;
          }
          const isPage2 = u.searchParams.get("pageCursor") === "p2";
          const bodyObj = isPage2
            ? {
                nextPageCursor: null,
                results: [
                  {
                    user_book_id: 20,
                    title: "Readwise Page 2 Book",
                    author: "RW Author 2",
                    category: "books",
                    highlights: [
                      {
                        id: 2002,
                        text: "Readwise page 2 highlight.",
                        highlighted_at: "2026-06-02T10:00:00Z"
                      }
                    ]
                  }
                ]
              }
            : {
                nextPageCursor: "p2",
                results: [
                  {
                    user_book_id: 10,
                    title: "Readwise Live Book",
                    author: "RW Author 1",
                    category: "books",
                    highlights: [
                      {
                        id: 1001,
                        text: "Readwise live highlight after 429 retry.",
                        highlighted_at: "2026-06-01T10:00:00Z"
                      }
                    ]
                  }
                ]
              };
          await pluginCdp.send("Fetch.fulfillRequest", {
            requestId,
            responseCode: 200,
            responseHeaders: [
              { name: "Content-Type", value: "application/json" },
              { name: "Access-Control-Allow-Origin", value: "*" }
            ],
            body: Buffer.from(JSON.stringify(bodyObj)).toString("base64")
          });
          return;
        }
        await pluginCdp.send("Fetch.continueRequest", { requestId });
      });
    });

    after(async () => {
      if (pluginCdp) pluginCdp.close();
      if (mainCdp) mainCdp.close();
      if (app) await app.stop();
    });

    it("mounts real DB graph and opens Reading Sync panel tabs", async () => {
      await waitFor(
        () => pluginCdp.eval("window.logseq.App.checkCurrentIsDbGraph()"),
        "DB graph active",
        20000,
        300
      );

      await openPanel(mainCdp, pluginCdp);
      const tabText = await pluginCdp.eval("document.getElementById('lrs-panel').textContent");
      assert.ok(
        tabText.includes("Import Files") && tabText.includes("Library"),
        "expected Import Files and Library tabs in Reading Sync panel"
      );

      await pluginCdp.eval(`window.logseq.updateSettings({
        bookTag: "Book",
        createMissingMetadataProperties: true,
        quoteStyle: "quote-tag",
        quoteTag: "Quote",
        locationProperty: "Location",
        sourceProperty: "Source",
        processedProperty: "Processed?",
        colorTagMap: "yellow=Important",
        groupByChapter: true,
        sectionHeading: "Highlights",
        preserveUserEdits: true,
        skipDeletedEntries: true,
        linkNewHighlightsInJournal: true,
        allowInsecureHttp: true,
        grimmoryEnabled: true,
        readwiseEnabled: true,
        kavitaEnabled: true,
        wallabagEnabled: true,
        karakeepEnabled: true,
        webdavEnabled: true
      })`);
    });

    it("connects all 6 remote servers via Quick Setup drawer", async () => {
      await quickSignIn("grimmory", { url: grimmorySrv.baseUrl, username: "reader", password: "pw" });
      await quickSignIn("readwise", { apiToken: "rw-live-tok" });
      await quickSignIn("kavita", { url: kavitaSrv.baseUrl, apiKey: "kav-live-key" });
      await quickSignIn("wallabag", {
        url: wallabagSrv.baseUrl,
        clientId: "cid",
        clientSecret: "csec",
        username: "u",
        password: "p"
      });
      await quickSignIn("karakeep", { url: karakeepSrv.baseUrl, apiKey: "kk-live-key" });
      await quickSignIn("webdav", { url: webdav.baseUrl, username: webdav.user, password: webdav.pass });
    });

    it("Grimmory: read-only preview shows sample notes, writes 0 pages pre-confirm, refreshes on 401, and commits on Confirm", async () => {
      await pluginCdp.eval(`document.querySelector('[data-remote-preview-id="grimmory"]').click()`);
      await waitFor(
        () => pluginCdp.eval("Boolean(document.getElementById('lrs-confirm-sync-btn'))"),
        "grimmory preview card",
        20000
      );
      const hasSamples = await pluginCdp.eval("Boolean(document.getElementById('lrs-preview-samples'))");
      assert.equal(hasSamples, true, "expected #lrs-preview-samples on preview card");

      const preConfirmPage = await pluginCdp.eval(
        `window.logseq.Editor.getPage("A Philosophy of Software Design")`
      );
      assert.equal(preConfirmPage, null, "preview must not write book page before Confirm");

      await pluginCdp.eval("document.getElementById('lrs-confirm-sync-btn').click()");
      await waitFor(
        () => pluginCdp.eval("!document.getElementById('lrs-confirm-sync-btn')"),
        "grimmory confirm",
        25000
      );

      for (const title of ["A Philosophy of Software Design", "Second Grimmory Book"]) {
        const pg = await pluginCdp.eval(`window.logseq.Editor.getPage(${JSON.stringify(title)})`);
        assert.ok(pg, `expected DB page "${title}" after confirming Grimmory preview`);
      }
    });

    it("Grimmory: preserveUserEdits protects locally edited DB blocks on remote update", async () => {
      const editTarget = await pluginCdp.eval(`(async function(){
        const p = await window.logseq.Editor.getPage("Second Grimmory Book");
        if (!p) return null;
        const tree = await window.logseq.Editor.getPageBlocksTree(p.uuid);
        const flat = [];
        const walk = (nodes) => { for (const n of nodes || []) { flat.push(n); walk(n.children); } };
        walk(tree);
        const hit = flat.find(b => String(b.content || b.title || "").includes("Simplicity is prerequisite"));
        if (!hit) return null;
        await window.logseq.Editor.updateBlock(hit.uuid, "USER LOCAL EDIT preserved");
        return hit.uuid;
      })()`);
      assert.ok(editTarget, "expected synced block in Second Grimmory Book");

      grimmoryState.entries[2].text = "Remote mutated quote that must NOT overwrite local edit.";
      grimmoryState.entries[2].updatedAt = "2026-06-10T10:00:00Z";
      await runRemoteSyncButton("grimmory");

      const afterEditText = await pluginCdp.eval(`(async function(){
        const b = await window.logseq.Editor.getBlock(${JSON.stringify(editTarget)});
        return b ? String(b.content || b.title || "") : "";
      })()`);
      assert.ok(
        afterEditText.includes("USER LOCAL EDIT preserved"),
        `expected local edit preserved, got: ${afterEditText}`
      );
    });

    it("Grimmory: always-on tombstones prevent deleted DB blocks from resurrecting", async () => {
      const deletedTarget = await pluginCdp.eval(`(async function(){
        const p = await window.logseq.Editor.getPage("A Philosophy of Software Design");
        if (!p) return null;
        const tree = await window.logseq.Editor.getPageBlocksTree(p.uuid);
        const flat = [];
        const walk = (nodes) => { for (const n of nodes || []) { flat.push(n); walk(n.children); } };
        walk(tree);
        const hit = flat.find(b => String(b.content || b.title || "").includes("Working code isn't enough"));
        if (!hit) return null;
        await window.logseq.Editor.removeBlock(hit.uuid);
        return hit.uuid;
      })()`);
      assert.ok(deletedTarget, "expected Working code block to exist before simulated user delete");

      await runRemoteSyncButton("grimmory");

      const resurrected = await pluginCdp.eval(`(async function(){
        const p = await window.logseq.Editor.getPage("A Philosophy of Software Design");
        const tree = await window.logseq.Editor.getPageBlocksTree(p.uuid);
        return JSON.stringify(tree).includes("Working code isn't enough");
      })()`);
      assert.equal(resurrected, false, "deleted block must NOT resurrect under always-on tombstones");
    });

    it("Readwise: handles 429 Retry-After and multi-page cursor pagination", async () => {
      await runRemoteSyncButton("readwise");
      assert.ok(
        readwiseAttempts >= 3,
        `expected Readwise 429 retry + 2 pages (>= 3 requests), got ${readwiseAttempts}`
      );

      for (const title of ["Readwise Live Book", "Readwise Page 2 Book"]) {
        const pg = await pluginCdp.eval(`window.logseq.Editor.getPage(${JSON.stringify(title)})`);
        assert.ok(pg, `expected DB page "${title}" from Readwise paginated sync`);
      }
    });

    it("Kavita, Wallabag, and Karakeep: syncs with 401 re-auth, OAuth2, and Sign Out", async () => {
      for (const id of ["kavita", "wallabag", "karakeep"]) {
        await runRemoteSyncButton(id);
      }

      for (const title of ["Kavita Live Series", "Wallabag Live Essay", "Karakeep Live Article"]) {
        const pg = await pluginCdp.eval(`window.logseq.Editor.getPage(${JSON.stringify(title)})`);
        assert.ok(pg, `expected DB page "${title}" from remote sync`);
      }

      // Sign out of Karakeep via UI button and confirm server card is removed
      await pluginCdp.eval(`document.querySelector('[data-signout-adapter-id="karakeep"]').click()`);
      await waitFor(
        () => pluginCdp.eval(`!document.querySelector('[data-remote-sync-id="karakeep"]')`),
        "karakeep sign-out",
        10000
      );
    });

    it("WebDAV: syncs multi-format files from live rootless Podman Apache mod_dav container", async () => {
      await runRemoteSyncButton("webdav");
      const atomicPg = await pluginCdp.eval(`window.logseq.Editor.getPage("Atomic Habits")`);
      assert.ok(atomicPg, `expected "Atomic Habits" DB page from ${webdav.backend} WebDAV sync`);
    });

    it("Offline file imports: imports all 8 formats via dropzone (including clean already-synced handling)", async () => {
      const offlineFixtures = [
        ["My Clippings.txt", readFixture("kindle/my-clippings.txt")],
        ["reading-journey.json", readFixture("libby/reading-journey.json")],
        ["koreader.lua", readFixture("koreader/meditations.sdr.lua")],
        ["sample.annot", readFixture("kobo/sample.annot")],
        ["readest.md", readFixture("readest/export.md")],
        ["sample.mrexpt", readFixture("moonreader/sample.mrexpt")],
        ["readwise.csv", readFixture("readwise-csv/export.csv")],
        ["reading-sync-v1.json", readFixture("generic-json/reading-sync-v1.json")],
        ["w3c.jsonld", readFixture("generic-json/w3c-annotations.jsonld")]
      ];
      for (const [fname, content] of offlineFixtures) {
        await importFileViaInput(pluginCdp, fname, content, { confirm: true });
      }

      for (const offlineTitle of [
        "Atomic Habits",
        "Meditations",
        "Designing Data-Intensive Applications"
      ]) {
        const pg = await pluginCdp.eval(`window.logseq.Editor.getPage(${JSON.stringify(offlineTitle)})`);
        assert.ok(pg, `expected offline DB page "${offlineTitle}"`);
      }
    });

    it("Journal linking: writes Reading Sync summary block to today's journal page", async () => {
      const journalInfo = await pluginCdp.eval(`(async function(){
        const j = typeof window.logseq.Editor.createJournalPage === 'function'
          ? await window.logseq.Editor.createJournalPage(new Date())
          : null;
        if (!j || !j.uuid) return { supported: false, text: '' };
        const tree = await window.logseq.Editor.getPageBlocksTree(j.uuid);
        return { supported: true, text: JSON.stringify(tree || []) };
      })()`);

      assert.equal(
        journalInfo.supported,
        true,
        "createJournalPage must be supported in Logseq DB graph"
      );
      assert.ok(
        journalInfo.text.includes("Reading Sync") || journalInfo.text.includes("[["),
        `expected Reading Sync block in today's journal, got: ${journalInfo.text.slice(0, 300)}`
      );
    });

    it("Sync options: enforces onlyEntriesWithNotes, colorTagMap (#Important), blockquote/note-first/top, and DB tag-namespace collision fallback", async () => {
      await pluginCdp.eval(`window.logseq.Editor.createTag("Important")`);
      await pluginCdp.eval(`window.logseq.updateSettings({
        quoteStyle: "blockquote",
        entryLayout: "note-first",
        insertAt: "top",
        bookPageTitleTemplate: "Book/{{title}}",
        onlyEntriesWithNotes: true
      })`);
      const optJson = JSON.stringify({
        schemaVersion: 1,
        payloads: [
          {
            book: {
              sourceId: "opt-test",
              externalBookId: "opt:1",
              title: "Options Matrix Book",
              authors: ["Tester"]
            },
            entries: [
              { syncId: "opt:1:1", entryType: "HIGHLIGHT", text: "No note excluded", note: "" },
              {
                syncId: "opt:1:2",
                entryType: "HIGHLIGHT",
                text: "With note included",
                note: "My kept note",
                color: "yellow"
              }
            ]
          }
        ]
      });
      await importFileViaInput(pluginCdp, "options.json", optJson, { confirm: true });

      const optCheck = await pluginCdp.eval(`(async function(){
        const p = await window.logseq.Editor.getPage("Options Matrix Book (Book)");
        const pNs = await window.logseq.Editor.getPage("Book/Options Matrix Book");
        const all = (await window.logseq.Editor.getAllPages() || [])
          .map(x => x.originalName || x.title || x.name)
          .filter(n => /Options Matrix|Book\\//i.test(String(n || "")));
        const target = p || pNs;
        const tree = target ? await window.logseq.Editor.getPageBlocksTree(target.uuid) : [];
        return {
          foundFallback: Boolean(p),
          foundNs: Boolean(pNs),
          all,
          status: document.getElementById('lrs-status')?.textContent || '',
          warnings: document.getElementById('lrs-warnings')?.textContent || '',
          errors: document.getElementById('lrs-errors')?.textContent || '',
          tree: JSON.stringify(tree)
        };
      })()`);

      assert.equal(
        optCheck.foundFallback,
        true,
        `expected fallback page "Options Matrix Book (Book)", got: ${JSON.stringify(optCheck)}`
      );
      assert.ok(
        optCheck.warnings.includes("tag (not a page)") || optCheck.warnings.includes("tag"),
        `expected helpful tag-namespace collision warning, got: ${optCheck.warnings}`
      );
      assert.ok(
        !optCheck.warnings.includes("tags not found"),
        `expected #Important tag matched without warning, got: ${optCheck.warnings}`
      );
      assert.ok(
        optCheck.tree.includes("With note included"),
        `expected entry with note to be synced, got: ${JSON.stringify(optCheck)}`
      );
      assert.ok(
        !optCheck.tree.includes("No note excluded"),
        "expected highlight-only entry to be excluded by onlyEntriesWithNotes"
      );
    });

    it("Runtime health: zero uncaught exceptions and zero Private element errors", () => {
      const privateErrors = logErrors.filter((e) => /private element/i.test(e));
      assert.equal(
        privateErrors.length,
        0,
        `unexpected Private element errors: ${privateErrors.join(" | ")}`
      );
      const fatalErrors = logErrors.filter((e) => e.startsWith("EXCEPTION:"));
      assert.equal(
        fatalErrors.length,
        0,
        `unexpected plugin exceptions: ${fatalErrors.join(" | ")}`
      );
    });
  });

  // -------------------------------------------------------------------------
  // Phase B: Real on-disk Markdown Graph
  // -------------------------------------------------------------------------

  describe("Phase B: Real on-disk Markdown Graph", () => {
    let mdGraph;
    let pagesDir;
    let mdApi;
    let createdBookFile;
    let existingBook;
    let existingPayload;
    const tombstones = new Set();
    const mdSettings = {
      bookTag: "Book",
      authorProperty: "Author",
      yearProperty: "Year",
      quoteStyle: "blockquote",
      groupByChapter: true,
      sectionHeading: "Highlights",
      preserveUserEdits: true,
      skipDeletedEntries: true
    };

    before(() => {
      mdGraph = path.join(tmpRoot, "md-graph");
      pagesDir = path.join(mdGraph, "pages");
      const journalsDir = path.join(mdGraph, "journals");
      fs.mkdirSync(path.join(mdGraph, "logseq"), { recursive: true });
      fs.mkdirSync(pagesDir, { recursive: true });
      fs.mkdirSync(journalsDir, { recursive: true });
      fs.writeFileSync(path.join(mdGraph, "logseq", "config.edn"), "{:meta/version 1}\n");
      fs.writeFileSync(
        path.join(pagesDir, "Existing Notes.md"),
        "- My handwritten note with no pre-block\n  - Indented thought\n"
      );

      mdApi = createDiskMarkdownLogseqApi(mdGraph);
      existingBook = model.normalizeBook({
        sourceId: "md-e2e",
        externalBookId: "md-e2e:book:1",
        title: "Existing Notes",
        authors: ["Ada"]
      });
      existingPayload = {
        book: existingBook,
        entries: [
          model.normalizeEntry({
            sourceId: "md-e2e",
            externalBookId: existingBook.externalBookId,
            syncId: "md-e2e:1",
            entryType: "HIGHLIGHT",
            text: "Synced into existing Markdown page.",
            note: "Markdown note",
            chapter: "Chapter One"
          }),
          model.normalizeEntry({
            sourceId: "md-e2e",
            externalBookId: existingBook.externalBookId,
            syncId: "md-e2e:2",
            entryType: "HIGHLIGHT",
            text: "Block user will delete from MD file.",
            note: "",
            chapter: "Chapter One"
          })
        ]
      };
    });

    it("disambiguates concept page while preserving handwritten notes without pre-block", async () => {
      const s1 = await syncEngine.syncPayloads(mdApi, [existingPayload], mdSettings, {
        dryRun: false,
        tombstoneSyncIds: tombstones
      });
      assert.equal(s1.errors.length, 0, s1.errors.join("; "));
      assert.equal(s1.added, 2);
      for (const id of s1.syncedEntryIds || []) tombstones.add(id);

      const existingFileContent = fs.readFileSync(path.join(pagesDir, "Existing Notes.md"), "utf8");
      assert.ok(
        existingFileContent.includes("My handwritten note with no pre-block"),
        `user block must stay intact:\n${existingFileContent}`
      );

      createdBookFile = fs
        .readdirSync(pagesDir)
        .find((f) => f.endsWith(".md") && f !== "Existing Notes.md" && /Existing Notes/i.test(f));
      assert.ok(
        createdBookFile,
        `expected disambiguated Existing Notes book page, got: ${fs.readdirSync(pagesDir).join(", ")}`
      );

      const diskContent = fs.readFileSync(path.join(pagesDir, createdBookFile), "utf8");
      assert.ok(
        diskContent.includes("> Synced into existing Markdown page."),
        `expected blockquote in MD file:\n${diskContent}`
      );
      assert.ok(
        diskContent.includes("Chapter One"),
        `expected chapter heading in MD file:\n${diskContent}`
      );
      assert.ok(
        diskContent.includes("reading-sync-id:: md-e2e:1"),
        `expected reading-sync-id:: property:\n${diskContent}`
      );
      assert.ok(
        diskContent.includes("reading-sync-hash::"),
        `expected reading-sync-hash:: property:\n${diskContent}`
      );
    });

    it("syncs live Podman WebDAV payloads into real .md files on disk", async () => {
      const webdavPayloads = await webdavAdapter.fetch({
        settings: { webdavUrl: webdav.baseUrl, allowInsecureHttp: true },
        session: { baseUrl: webdav.baseUrl, username: webdav.user, password: webdav.pass }
      });
      assert.ok(webdavPayloads.length >= 2, `expected >= 2 WebDAV payloads from ${webdav.backend}`);

      const sDav = await syncEngine.syncPayloads(mdApi, webdavPayloads, mdSettings, {
        dryRun: false,
        tombstoneSyncIds: tombstones
      });
      assert.equal(sDav.errors.length, 0, sDav.errors.join("; "));
      assert.ok(sDav.added >= 2);
      for (const id of sDav.syncedEntryIds || []) tombstones.add(id);

      const mdFiles = fs.readdirSync(pagesDir).filter((f) => f.endsWith(".md"));
      assert.ok(
        mdFiles.length >= 3,
        `expected >= 3 .md book pages on disk, got ${mdFiles.join(", ")}`
      );
    });

    it("preserves locally edited Markdown blocks on remote update", async () => {
      assert.ok(createdBookFile, "expected createdBookFile from first Markdown test");
      const targetBookTitle = createdBookFile.replace(/\.md$/, "");
      const bookFilePath = path.join(pagesDir, createdBookFile);
      const page1 = await mdApi.Editor.getPage(targetBookTitle);
      const flat1 = [];
      const walk = (nodes) => {
        for (const n of nodes || []) {
          flat1.push(n);
          walk(n.children);
        }
      };
      walk(await mdApi.Editor.getPageBlocksTree(page1.uuid));
      const blkEdit = flat1.find((b) =>
        String(b.content).includes("Synced into existing Markdown page.")
      );
      assert.ok(blkEdit, "expected blkEdit");

      const preservedProps = String(blkEdit.content)
        .split("\n")
        .filter((l) => /^reading-sync-[a-z-]+::/.test(l.trim()))
        .join("\n");
      await mdApi.Editor.updateBlock(
        blkEdit.uuid,
        preservedProps
          ? `USER EDITED MARKDOWN BLOCK\n${preservedProps}`
          : "USER EDITED MARKDOWN BLOCK"
      );

      const updatedPayload = {
        book: existingPayload.book,
        entries: [
          model.normalizeEntry({
            sourceId: "md-e2e",
            externalBookId: existingBook.externalBookId,
            syncId: "md-e2e:1",
            entryType: "HIGHLIGHT",
            text: "Remote updated MD text.",
            note: "Markdown note",
            chapter: "Chapter One"
          }),
          existingPayload.entries[1]
        ]
      };
      const sEdit = await syncEngine.syncPayloads(mdApi, [updatedPayload], mdSettings, {
        dryRun: false,
        tombstoneSyncIds: tombstones
      });
      assert.equal(
        sEdit.skippedLocalEdit,
        1,
        `expected skippedLocalEdit=1, got ${JSON.stringify(sEdit)}`
      );
      assert.ok(fs.readFileSync(bookFilePath, "utf8").includes("USER EDITED MARKDOWN BLOCK"));
    });

    it("enforces always-on tombstones when a synced block is deleted from disk", async () => {
      assert.ok(createdBookFile, "expected createdBookFile from first Markdown test");
      const targetBookTitle = createdBookFile.replace(/\.md$/, "");
      const bookFilePath = path.join(pagesDir, createdBookFile);
      const page1 = await mdApi.Editor.getPage(targetBookTitle);
      const flat1 = [];
      const walk = (nodes) => {
        for (const n of nodes || []) {
          flat1.push(n);
          walk(n.children);
        }
      };
      walk(await mdApi.Editor.getPageBlocksTree(page1.uuid));
      const blkDel = flat1.find((b) =>
        String(b.content).includes("Block user will delete from MD file.")
      );
      assert.ok(blkDel, "expected blkDel");
      assert.equal(mdApi._deleteBlockFromDisk(blkDel.uuid), true);

      const sDel = await syncEngine.syncPayloads(mdApi, [existingPayload], mdSettings, {
        dryRun: false,
        tombstoneSyncIds: tombstones
      });
      assert.equal(
        sDel.skippedDeleted,
        1,
        `expected skippedDeleted=1, got ${JSON.stringify(sDel)}`
      );
      assert.ok(
        !fs.readFileSync(bookFilePath, "utf8").includes("Block user will delete from MD file.")
      );
    });
  });
});
