import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import webdavAdapter from "../../src/adapters/webdav.js";
import kavitaAdapter from "../../src/adapters/kavita.js";
import wallabagAdapter from "../../src/adapters/wallabag.js";
import karakeepAdapter from "../../src/adapters/karakeep.js";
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
const FIXTURES_DIR = path.join(REPO_ROOT, "test", "fixtures");

const CONTAINER_NAMES = {
  webdav: "lrs-ci-webdav",
  kavita: "lrs-ci-kavita",
  wallabag: "lrs-ci-wallabag",
  karakeep: "lrs-ci-karakeep"
};

const IMAGES = {
  webdav: "docker.io/library/httpd:alpine",
  kavita: "docker.io/jvmilazz0/kavita:latest",
  wallabag: "docker.io/wallabag/wallabag:latest",
  karakeep: "ghcr.io/karakeep-app/karakeep:release"
};

function detectContainerEngine() {
  if (process.env.SKIP_CONTAINERS === "1" || process.env.SKIP_CONTAINERS === "true") {
    return { engine: null, skipReason: "SKIP_CONTAINERS=1 set" };
  }
  const candidates = process.env.CONTAINER_ENGINE
    ? [process.env.CONTAINER_ENGINE]
    : ["podman", "docker"];

  for (const bin of candidates) {
    const check = spawnSync(bin, ["info"], { stdio: "ignore", timeout: 8000 });
    if (check.status === 0) {
      return { engine: bin, skipReason: null };
    }
  }
  return {
    engine: null,
    skipReason: "No usable container runtime (podman or docker) detected"
  };
}

function parseEnabledTargets() {
  const raw = String(process.env.LIVE_CONTAINERS || "webdav")
    .trim()
    .toLowerCase();
  if (raw === "all") {
    return new Set(["webdav", "kavita", "wallabag", "karakeep"]);
  }
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

const { engine: ENGINE, skipReason: ENGINE_SKIP_REASON } = detectContainerEngine();
const ENABLED_TARGETS = parseEnabledTargets();

function targetSkipReason(target) {
  if (ENGINE_SKIP_REASON) return ENGINE_SKIP_REASON;
  if (!ENABLED_TARGETS.has(target)) {
    return `Target "${target}" not enabled in LIVE_CONTAINERS (default: "webdav"; set LIVE_CONTAINERS=all to run all 4 servers)`;
  }
  return false;
}

function readFixture(relPath) {
  return fs.readFileSync(path.join(FIXTURES_DIR, relPath), "utf8");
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function forceRemoveContainer(name) {
  if (!ENGINE) return;
  spawnSync(ENGINE, ["rm", "-f", name], { stdio: "ignore", timeout: 15000 });
}

function getContainerLogs(name) {
  if (!ENGINE) return "";
  const res = spawnSync(ENGINE, ["logs", "--tail", "60", name], {
    encoding: "utf8",
    timeout: 10000
  });
  return `${res.stdout || ""}\n${res.stderr || ""}`.trim();
}

function volumeMountArg(hostPath, containerPath, readOnly = false) {
  const mode = readOnly
    ? ENGINE === "podman"
      ? "ro,Z"
      : "ro"
    : ENGINE === "podman"
      ? "Z"
      : "rw";
  return `${hostPath}:${containerPath}:${mode}`;
}

async function pollHttpReady(url, { expectedStatus = 200, headers = {}, method = "GET", timeoutMs = 120000, containerName = "" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastDetail = "no response yet";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { method, headers });
      if (
        (typeof expectedStatus === "number" && res.status === expectedStatus) ||
        (typeof expectedStatus === "function" && expectedStatus(res.status))
      ) {
        return res;
      }
      lastDetail = `HTTP ${res.status}`;
    } catch (err) {
      lastDetail = err && err.message ? err.message : String(err);
    }
    await sleep(500);
  }
  const logs = containerName ? `\nContainer logs (${containerName}):\n${getContainerLogs(containerName)}` : "";
  throw new Error(`Timed out waiting for ${method} ${url} (${lastDetail})${logs}`);
}

// ---------------------------------------------------------------------------
// 1. WebDAV (Apache httpd:alpine + mod_dav + Basic Auth)
// ---------------------------------------------------------------------------

describe("Live Container: WebDAV (Apache httpd:alpine + mod_dav)", { skip: targetSkipReason("webdav") }, () => {
  const name = CONTAINER_NAMES.webdav;
  const username = "lrsreader";
  const password = "lrs-webdav-password-123";
  let tmpDir;
  let baseUrl;

  before(async () => {
    forceRemoveContainer(name);
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lrs-live-webdav-"));
    const filesDir = path.join(tmpDir, "files");
    const confDir = path.join(tmpDir, "conf");
    const subDir = path.join(filesDir, "nested-ignored");
    fs.mkdirSync(subDir, { recursive: true });
    fs.mkdirSync(confDir, { recursive: true });

    // Seed real sanitized fixtures across Kindle, KOReader, and Kobo
    fs.writeFileSync(path.join(filesDir, "My Clippings.txt"), readFixture("kindle/my-clippings.txt"));
    fs.writeFileSync(path.join(filesDir, "export.json"), readFixture("koreader/export.json"));
    fs.writeFileSync(path.join(filesDir, "sample.annot"), readFixture("kobo/sample.annot"));
    fs.writeFileSync(path.join(filesDir, "cover.epub"), "ignored binary ebook placeholder");
    fs.writeFileSync(path.join(subDir, "nested.txt"), readFixture("kindle/my-clippings.txt"));

    const htpasswd = execFileSync(
      ENGINE,
      ["run", "--rm", IMAGES.webdav, "/usr/local/apache2/bin/htpasswd", "-nbB", username, password],
      { encoding: "utf8", timeout: 30000 }
    ).trim();
    fs.writeFileSync(path.join(confDir, "htpasswd"), `${htpasswd}\n`);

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
    AuthName "Reading Sync WebDAV CI"
    AuthUserFile /etc/httpd-lrs/htpasswd
    <LimitExcept OPTIONS>
        Require valid-user
    </LimitExcept>
</Directory>
`;
    fs.writeFileSync(path.join(confDir, "httpd.conf"), httpdConf);

    fs.chmodSync(tmpDir, 0o755);
    fs.chmodSync(filesDir, 0o755);
    fs.chmodSync(subDir, 0o755);
    fs.chmodSync(confDir, 0o755);
    for (const f of fs.readdirSync(filesDir)) {
      const fp = path.join(filesDir, f);
      if (fs.statSync(fp).isFile()) fs.chmodSync(fp, 0o644);
    }
    for (const f of fs.readdirSync(confDir)) {
      fs.chmodSync(path.join(confDir, f), 0o644);
    }

    const port = await getFreePort();
    execFileSync(
      ENGINE,
      [
        "run",
        "-d",
        "--rm",
        "--name",
        name,
        "-p",
        `127.0.0.1:${port}:80`,
        "-v",
        volumeMountArg(filesDir, "/srv/webdav", true),
        "-v",
        volumeMountArg(confDir, "/etc/httpd-lrs", true),
        IMAGES.webdav,
        "httpd",
        "-D",
        "FOREGROUND",
        "-f",
        "/etc/httpd-lrs/httpd.conf"
      ],
      { encoding: "utf8", timeout: 30000 }
    );

    baseUrl = `http://127.0.0.1:${port}/webdav`;
    const authHeader = `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
    await pollHttpReady(`${baseUrl}/`, {
      method: "PROPFIND",
      headers: { Authorization: authHeader, Depth: "1" },
      expectedStatus: 207,
      timeoutMs: 20000,
      containerName: name
    });
  });

  after(() => {
    forceRemoveContainer(name);
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("verifies PROPFIND Depth: 1 -> 207, Basic auth enforcement, signIn, testConnection, and multi-format fetch", async () => {
    const authHeader = `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
    const propRes = await fetch(`${baseUrl}/`, {
      method: "PROPFIND",
      headers: { Authorization: authHeader, Depth: "1" }
    });
    assert.equal(propRes.status, 207);
    const propXml = await propRes.text();
    assert.match(propXml, /multistatus/i);

    await assert.rejects(
      () =>
        webdavAdapter.signIn({
          credentials: { url: baseUrl, username, password: "wrong-password" },
          settings: { allowInsecureHttp: true }
        }),
      (err) => Boolean(err && err.isAuthError === true)
    );

    const signInRes = await webdavAdapter.signIn({
      credentials: { url: baseUrl, username, password },
      settings: { allowInsecureHttp: true }
    });
    assert.equal(signInRes.ok, true);
    // 3 candidate highlight files at top level (.epub and subfolder skipped)
    assert.equal(signInRes.info.fileCount, 3);

    const connRes = await webdavAdapter.testConnection({
      session: signInRes.session,
      settings: { allowInsecureHttp: true }
    });
    assert.equal(connRes.ok, true);
    assert.equal(connRes.entryCount, 3);

    const envelope = await webdavAdapter.fetch({
      session: signInRes.session,
      settings: { allowInsecureHttp: true },
      returnEnvelope: true
    });
    assert.ok(Array.isArray(envelope.payloads));
    assert.ok(envelope.payloads.length >= 3, `expected >= 3 books from Kindle/KOReader/Kobo, got ${envelope.payloads.length}`);
    const sourceIds = new Set(envelope.payloads.map((p) => p.book.sourceId));
    assert.equal(sourceIds.has("kindle"), true);
    assert.equal(sourceIds.has("koreader"), true);
    assert.equal(sourceIds.has("kobo"), true);
    const totalEntries = envelope.payloads.reduce((sum, p) => sum + p.entries.length, 0);
    assert.ok(totalEntries >= 4, `expected >= 4 parsed entries, got ${totalEntries}`);
    assert.equal(typeof envelope.nextCursor, "string");
  });
});

// ---------------------------------------------------------------------------
// 2. Kavita (jvmilazz0/kavita:latest)
// ---------------------------------------------------------------------------

describe("Live Container: Kavita (jvmilazz0/kavita:latest)", { skip: targetSkipReason("kavita") }, () => {
  const name = CONTAINER_NAMES.kavita;
  let baseUrl;
  let apiKey;

  before(async () => {
    forceRemoveContainer(name);
    const port = await getFreePort();
    execFileSync(
      ENGINE,
      [
        "run",
        "-d",
        "--rm",
        "--name",
        name,
        "-p",
        `127.0.0.1:${port}:5000`,
        IMAGES.kavita
      ],
      { encoding: "utf8", timeout: 60000 }
    );
    baseUrl = `http://127.0.0.1:${port}`;

    await pollHttpReady(`${baseUrl}/api/Health`, {
      expectedStatus: 200,
      timeoutMs: 120000,
      containerName: name
    });

    const regPayload = {
      username: "lrsadmin",
      email: "lrsadmin@example.com",
      password: "StrongPassword123!"
    };
    const regRes = await fetch(`${baseUrl}/api/Account/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(regPayload)
    });
    assert.equal(regRes.ok, true, `Kavita register failed with HTTP ${regRes.status}: ${await regRes.clone().text()}`);
    let userDto = await regRes.json().catch(() => ({}));

    if (!userDto || !userDto.apiKey) {
      const loginRes = await fetch(`${baseUrl}/api/Account/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ username: regPayload.username, password: regPayload.password })
      });
      assert.equal(loginRes.ok, true, `Kavita login failed with HTTP ${loginRes.status}`);
      userDto = await loginRes.json();
    }

    if (!userDto.apiKey && userDto.token) {
      const resetRes = await fetch(`${baseUrl}/api/Account/reset-api-key`, {
        method: "POST",
        headers: { Authorization: `Bearer ${userDto.token}`, Accept: "application/json" }
      });
      if (resetRes.ok) {
        const rawKey = (await resetRes.text()).trim().replace(/^"|"$/g, "");
        if (rawKey) userDto.apiKey = rawKey;
      }
    }

    apiKey = String(userDto.apiKey || "").trim();
    assert.ok(apiKey.length > 0, `Expected non-empty Kavita apiKey from login response, got: ${JSON.stringify(userDto)}`);
  });

  after(() => {
    forceRemoveContainer(name);
  });

  it("authenticates via /api/Plugin/authenticate and queries real .NET Kavita Annotation endpoints", async () => {
    await assert.rejects(
      () =>
        kavitaAdapter.signIn({
          credentials: { url: baseUrl, apiKey: "invalid-kavita-api-key" },
          settings: { allowInsecureHttp: true }
        }),
      (err) => Boolean(err && err.isAuthError === true)
    );

    const signInRes = await kavitaAdapter.signIn({
      credentials: { url: baseUrl, apiKey },
      settings: { allowInsecureHttp: true }
    });
    assert.equal(signInRes.ok, true);
    assert.ok(signInRes.session.accessToken.length > 10);

    const connRes = await kavitaAdapter.testConnection({
      session: signInRes.session,
      settings: { allowInsecureHttp: true }
    });
    assert.equal(connRes.ok, true);
    assert.equal(typeof connRes.entryCount, "number");

    const envelope = await kavitaAdapter.fetch({
      session: signInRes.session,
      settings: { allowInsecureHttp: true },
      returnEnvelope: true
    });
    assert.ok(Array.isArray(envelope.payloads));
    assert.equal(typeof envelope.nextCursor, "string");
  });
});

// ---------------------------------------------------------------------------
// 3. Wallabag (wallabag/wallabag:latest)
// ---------------------------------------------------------------------------

describe("Live Container: Wallabag (wallabag/wallabag:latest)", { skip: targetSkipReason("wallabag") }, () => {
  const name = CONTAINER_NAMES.wallabag;
  let baseUrl;
  let port;
  let oauthCreds;

  before(async () => {
    forceRemoveContainer(name);
    port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;
    execFileSync(
      ENGINE,
      [
        "run",
        "-d",
        "--rm",
        "--name",
        name,
        "-p",
        `127.0.0.1:${port}:80`,
        "-e",
        `SYMFONY__ENV__DOMAIN_NAME=${baseUrl}`,
        "-e",
        "SYMFONY__ENV__FOSUSER_REGISTRATION=false",
        IMAGES.wallabag
      ],
      { encoding: "utf8", timeout: 60000 }
    );

    await pollHttpReady(`${baseUrl}/api/info.json`, {
      expectedStatus: 200,
      timeoutMs: 150000,
      containerName: name
    });

    // Create/ensure user via Symfony bin/console and provision an OAuth2 client in Wallabag's SQLite DB
    const username = "lrsreader";
    const password = "LrsWallabagPassword123!";
    const createUserRes = spawnSync(
      ENGINE,
      [
        "exec",
        "-w",
        "/var/www/wallabag",
        name,
        "php",
        "bin/console",
        "fos:user:create",
        username,
        "lrsreader@example.com",
        password,
        "--env=prod"
      ],
      { encoding: "utf8", timeout: 30000 }
    );
    const activeUser = createUserRes.status === 0 ? username : "wallabag";
    const activePass = createUserRes.status === 0 ? password : "wallabag";
    if (createUserRes.status === 0) {
      spawnSync(
        ENGINE,
        ["exec", "-w", "/var/www/wallabag", name, "php", "bin/console", "fos:user:activate", username, "--env=prod"],
        { stdio: "ignore", timeout: 20000 }
      );
    }

    const phpProvision = `
      $dbPath = "/var/www/wallabag/data/db/wallabag.sqlite";
      $pdo = new PDO("sqlite:" . $dbPath);
      $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
      $tables = $pdo->query("SELECT name FROM sqlite_master WHERE type='table'")->fetchAll(PDO::FETCH_COLUMN);
      $clientTable = null;
      $userTable = null;
      foreach ($tables as $t) {
        if (stripos($t, "oauth2_clients") !== false) $clientTable = $t;
        if ($t === "wallabag_user" || $t === "user") $userTable = $t;
      }
      if (!$clientTable) { throw new RuntimeException("No oauth2_clients table in " . implode(",", $tables)); }
      $cols = $pdo->query("PRAGMA table_info(" . $clientTable . ")")->fetchAll(PDO::FETCH_ASSOC);
      $colNames = array_map(fn($c) => $c["name"], $cols);
      $randomId = "lrscirandom123";
      $secret = "lrscisecret456";
      $fields = ["random_id" => $randomId, "redirect_uris" => "a:0:{}", "secret" => $secret, "allowed_grant_types" => 'a:2:{i:0;s:8:"password";i:1;s:13:"refresh_token";}'];
      if (in_array("name", $colNames, true)) { $fields["name"] = "ReadingSyncCI"; }
      if (in_array("user_id", $colNames, true) && $userTable) {
        $stmt = $pdo->prepare("SELECT id FROM " . $userTable . " WHERE username = ?");
        $stmt->execute([${JSON.stringify(activeUser)}]);
        $uid = $stmt->fetchColumn();
        if ($uid) { $fields["user_id"] = $uid; }
      }
      $keys = implode(", ", array_keys($fields));
      $placeholders = implode(", ", array_fill(0, count($fields), "?"));
      $ins = $pdo->prepare("INSERT INTO " . $clientTable . " (" . $keys . ") VALUES (" . $placeholders . ")");
      $ins->execute(array_values($fields));
      $id = $pdo->lastInsertId();
      echo json_encode(["clientId" => $id . "_" . $randomId, "clientSecret" => $secret]);
    `;
    const oauthOut = execFileSync(
      ENGINE,
      ["exec", "-w", "/var/www/wallabag", name, "php", "-r", phpProvision],
      { encoding: "utf8", timeout: 20000 }
    ).trim();
    const parsedOAuth = JSON.parse(oauthOut);
    oauthCreds = {
      url: baseUrl,
      clientId: parsedOAuth.clientId,
      clientSecret: parsedOAuth.clientSecret,
      username: activeUser,
      password: activePass
    };
  });

  after(() => {
    forceRemoveContainer(name);
  });

  it("exchanges OAuth2 tokens, seeds an entry + annotation via REST API, and syncs via wallabagAdapter", async () => {
    const signInRes = await wallabagAdapter.signIn({
      credentials: oauthCreds,
      settings: { allowInsecureHttp: true }
    });
    assert.equal(signInRes.ok, true);
    assert.ok(signInRes.session.accessToken.length > 10);
    assert.equal("password" in signInRes.session, false, "raw password must never be stored in Wallabag session");

    // Seed an entry + annotation via real Wallabag REST API
    const entryRes = await fetch(`${baseUrl}/api/entries.json`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${signInRes.session.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        url: `${baseUrl}/api/info.json`,
        title: "Live Wallabag CI Article",
        content: "<p>Non-destructive reading sync keeps your personal notes safe across updates.</p>"
      })
    });
    assert.equal(entryRes.ok, true, `Wallabag POST /api/entries.json failed: HTTP ${entryRes.status}`);
    const createdEntry = await entryRes.json();
    assert.ok(createdEntry && createdEntry.id != null, "expected created Wallabag entry id");

    const annotRes = await fetch(`${baseUrl}/api/annotations/${createdEntry.id}.json`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${signInRes.session.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        text: "Wallabag CI margin note",
        quote: "Non-destructive reading sync keeps your personal notes safe",
        ranges: [{ start: "/p[1]", startOffset: 0, end: "/p[1]", endOffset: 58 }]
      })
    });
    assert.equal(annotRes.ok, true, `Wallabag POST /api/annotations failed: HTTP ${annotRes.status}`);

    const connRes = await wallabagAdapter.testConnection({
      session: signInRes.session,
      settings: { allowInsecureHttp: true }
    });
    assert.equal(connRes.ok, true);
    assert.ok(connRes.entryCount >= 1);

    const envelope = await wallabagAdapter.fetch({
      session: signInRes.session,
      settings: { allowInsecureHttp: true },
      returnEnvelope: true
    });
    assert.equal(envelope.payloads.length, 1);
    assert.equal(envelope.payloads[0].book.title, "Live Wallabag CI Article");
    assert.equal(envelope.payloads[0].entries.length, 1);
    assert.equal(
      envelope.payloads[0].entries[0].text,
      "Non-destructive reading sync keeps your personal notes safe"
    );
    assert.equal(envelope.payloads[0].entries[0].note, "Wallabag CI margin note");
  });
});

// ---------------------------------------------------------------------------
// 4. Karakeep (ghcr.io/karakeep-app/karakeep:release)
// ---------------------------------------------------------------------------

async function provisionKarakeepApiKeyAndSeed(baseUrl) {
  const email = "lrsci@example.com";
  const password = "StrongPassword123!";
  const userPayload = {
    name: "LRS CI",
    email,
    password,
    confirmPassword: password
  };

  // Register user via tRPC (supports both superjson and plain tRPC envelopes)
  let regOk = false;
  for (const body of [
    { "0": { json: userPayload } },
    { "0": userPayload }
  ]) {
    const res = await fetch(`${baseUrl}/api/trpc/users.create?batch=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if (res.ok) {
      regOk = true;
      break;
    }
  }
  assert.equal(regOk, true, "Failed to register initial Karakeep user via /api/trpc/users.create");

  // Obtain NextAuth CSRF token + cookies, then exchange credentials for session cookie
  const cookieJar = new Map();
  const collectCookies = (res) => {
    const setCookies =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : (res.headers.get("set-cookie") || "").split(/,(?=\s*[A-Za-z0-9_.-]+=)/).filter(Boolean);
    for (const raw of setCookies) {
      const pair = raw.split(";")[0];
      const eq = pair.indexOf("=");
      if (eq > 0) {
        cookieJar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
    }
  };
  const cookieHeader = () =>
    Array.from(cookieJar.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");

  const csrfRes = await fetch(`${baseUrl}/api/auth/csrf`);
  collectCookies(csrfRes);
  const { csrfToken } = await csrfRes.json();
  assert.ok(csrfToken, "Expected NextAuth csrfToken from Karakeep /api/auth/csrf");

  const loginBody = new URLSearchParams({
    email,
    password,
    csrfToken,
    redirect: "false",
    json: "true"
  });
  const loginRes = await fetch(`${baseUrl}/api/auth/callback/credentials`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: cookieHeader()
    },
    body: loginBody.toString()
  });
  collectCookies(loginRes);

  // Create API key via authenticated tRPC
  let apiKey = "";
  for (const body of [{ "0": { json: { name: "lrs-ci" } } }, { "0": { name: "lrs-ci" } }]) {
    const keyRes = await fetch(`${baseUrl}/api/trpc/apiKeys.create?batch=1`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookieHeader()
      },
      body: JSON.stringify(body)
    });
    if (!keyRes.ok) continue;
    const keyData = await keyRes.json();
    const item = Array.isArray(keyData) ? keyData[0] : keyData;
    const unwrapped =
      (item && item.result && item.result.data && (item.result.data.json || item.result.data)) || {};
    if (unwrapped.key) {
      apiKey = String(unwrapped.key).trim();
      break;
    }
  }
  assert.ok(apiKey.length > 0, "Expected API key from Karakeep /api/trpc/apiKeys.create");

  // Seed bookmark + highlight via documented /api/v1/ REST endpoints
  const bmRes = await fetch(`${baseUrl}/api/v1/bookmarks`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({
      type: "text",
      title: "Karakeep Live CI Note",
      text: "Local-first reading highlights stay portable across tools."
    })
  });
  assert.equal(bmRes.ok, true, `Karakeep POST /api/v1/bookmarks failed: HTTP ${bmRes.status} ${await bmRes.clone().text()}`);
  const bm = await bmRes.json();
  assert.ok(bm && bm.id, "Expected Karakeep bookmark id");

  const hlRes = await fetch(`${baseUrl}/api/v1/highlights`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({
      bookmarkId: bm.id,
      startOffset: 0,
      endOffset: 58,
      color: "yellow",
      text: "Local-first reading highlights stay portable across tools.",
      note: "Seeded via Karakeep REST API v1"
    })
  });
  assert.equal(hlRes.ok, true, `Karakeep POST /api/v1/highlights failed: HTTP ${hlRes.status} ${await hlRes.clone().text()}`);

  return { apiKey, bookmarkId: bm.id };
}

describe("Live Container: Karakeep (ghcr.io/karakeep-app/karakeep:release)", { skip: targetSkipReason("karakeep") }, () => {
  const name = CONTAINER_NAMES.karakeep;
  let tmpDir;
  let baseUrl;
  let apiKey;

  before(async () => {
    forceRemoveContainer(name);
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lrs-live-karakeep-"));
    fs.chmodSync(tmpDir, 0o777);
    const port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;

    execFileSync(
      ENGINE,
      [
        "run",
        "-d",
        "--rm",
        "--name",
        name,
        "-p",
        `127.0.0.1:${port}:3000`,
        "-e",
        "DATA_DIR=/data",
        "-e",
        "NEXTAUTH_SECRET=lrs-ci-karakeep-secret-minimum-32-chars",
        "-e",
        `NEXTAUTH_URL=${baseUrl}`,
        "-e",
        "DISABLE_NEW_RELEASE_CHECK=true",
        "-v",
        volumeMountArg(tmpDir, "/data", false),
        IMAGES.karakeep
      ],
      { encoding: "utf8", timeout: 60000 }
    );

    await pollHttpReady(`${baseUrl}/api/health`, {
      expectedStatus: (code) => code === 200 || code === 204,
      timeoutMs: 120000,
      containerName: name
    });

    ({ apiKey } = await provisionKarakeepApiKeyAndSeed(baseUrl));
  });

  after(() => {
    forceRemoveContainer(name);
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("verifies API key sign-in, testConnection, and highlight + bookmark metadata fetch via karakeepAdapter", async () => {
    await assert.rejects(
      () =>
        karakeepAdapter.signIn({
          credentials: { url: baseUrl, apiKey: "ak1_invalid_key" },
          settings: { allowInsecureHttp: true }
        }),
      (err) => Boolean(err && err.isAuthError === true)
    );

    const signInRes = await karakeepAdapter.signIn({
      credentials: { url: baseUrl, apiKey },
      settings: { allowInsecureHttp: true }
    });
    assert.equal(signInRes.ok, true);

    const connRes = await karakeepAdapter.testConnection({
      session: signInRes.session,
      settings: { allowInsecureHttp: true }
    });
    assert.equal(connRes.ok, true);
    assert.equal(connRes.entryCount, 1);

    const envelope = await karakeepAdapter.fetch({
      session: signInRes.session,
      settings: { allowInsecureHttp: true },
      returnEnvelope: true
    });
    assert.equal(envelope.payloads.length, 1);
    assert.equal(envelope.payloads[0].book.title, "Karakeep Live CI Note");
    assert.equal(envelope.payloads[0].entries.length, 1);
    assert.equal(
      envelope.payloads[0].entries[0].text,
      "Local-first reading highlights stay portable across tools."
    );
    assert.equal(envelope.payloads[0].entries[0].note, "Seeded via Karakeep REST API v1");
  });
});
