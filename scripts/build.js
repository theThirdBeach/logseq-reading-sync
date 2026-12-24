"use strict";

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");
const VENDOR_DIR = path.join(DIST, "vendor");
const LOGSEQ_LIBS_JS = path.join(ROOT, "node_modules", "@logseq", "libs", "dist", "lsplugin.user.js");
const LOGSEQ_LIBS_LICENSE = path.join(ROOT, "node_modules", "@logseq", "libs", "dist", "lsplugin.user.js.LICENSE.txt");

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

function build() {
  if (!fs.existsSync(LOGSEQ_LIBS_JS)) {
    throw new Error(
      `Missing ${LOGSEQ_LIBS_JS}. Run "npm install" before building.`
    );
  }

  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(VENDOR_DIR, { recursive: true });

  // Vendor @logseq/libs runtime so dist/ has zero node_modules dependencies
  fs.copyFileSync(LOGSEQ_LIBS_JS, path.join(VENDOR_DIR, "lsplugin.user.js"));
  if (fs.existsSync(LOGSEQ_LIBS_LICENSE)) {
    fs.copyFileSync(LOGSEQ_LIBS_LICENSE, path.join(VENDOR_DIR, "lsplugin.user.js.LICENSE.txt"));
  }

  // Rewrite index.html to point at ./vendor/lsplugin.user.js
  const rawHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const distHtml = rawHtml.replace(
    "./node_modules/@logseq/libs/dist/lsplugin.user.js",
    "./vendor/lsplugin.user.js"
  );
  if (distHtml.includes("node_modules/")) {
    throw new Error("dist/index.html still contains a reference to node_modules/");
  }
  fs.writeFileSync(path.join(DIST, "index.html"), distHtml, "utf8");

  // Copy runtime assets
  for (const name of ["icon.svg", "index.js", "README.md", "LICENSE"]) {
    const src = path.join(ROOT, name);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(DIST, name));
    }
  }
  copyRecursive(path.join(ROOT, "src"), path.join(DIST, "src"));

  // Write self-contained dist/package.json
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const distPkg = {
    name: pkg.name,
    version: pkg.version,
    title: pkg.title,
    description: pkg.description,
    author: pkg.author,
    main: "index.html",
    license: pkg.license,
    repository: pkg.repository,
    homepage: pkg.homepage,
    bugs: pkg.bugs,
    keywords: pkg.keywords,
    logseq: pkg.logseq
  };
  fs.writeFileSync(path.join(DIST, "package.json"), JSON.stringify(distPkg, null, 2) + "\n", "utf8");

  console.log(`Built self-contained plugin package in ${DIST}`);
}

build();
