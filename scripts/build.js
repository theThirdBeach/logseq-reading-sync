import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");
const VENDOR_DIR = path.join(DIST, "vendor");
const LOGSEQ_LIBS_JS = path.join(ROOT, "node_modules", "@logseq", "libs", "dist", "lsplugin.user.js");
const LOGSEQ_LIBS_LICENSE = path.join(ROOT, "node_modules", "@logseq", "libs", "dist", "lsplugin.user.js.LICENSE.txt");

function buildDistHtml() {
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Reading Sync</title>
  </head>
  <body>
    <div id="lrs-root"></div>
    <script src="./vendor/lsplugin.user.js"></script>
    <script src="./index.js"></script>
  </body>
</html>
`;
}

async function build() {
  if (!fs.existsSync(LOGSEQ_LIBS_JS)) {
    throw new Error(
      `Missing ${LOGSEQ_LIBS_JS}. Run "npm install" before building.`
    );
  }

  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(VENDOR_DIR, { recursive: true });

  await esbuild.build({
    entryPoints: [path.join(ROOT, "src", "entry.js")],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["es2022"],
    minify: false,
    outfile: path.join(DIST, "index.js")
  });

  // Vendor @logseq/libs runtime so dist/ has zero node_modules dependencies
  fs.copyFileSync(LOGSEQ_LIBS_JS, path.join(VENDOR_DIR, "lsplugin.user.js"));
  if (fs.existsSync(LOGSEQ_LIBS_LICENSE)) {
    fs.copyFileSync(LOGSEQ_LIBS_LICENSE, path.join(VENDOR_DIR, "lsplugin.user.js.LICENSE.txt"));
  }

  // Write self-contained dist/index.html (zero node_modules references)
  const distHtml = buildDistHtml();
  if (distHtml.includes("node_modules/")) {
    throw new Error("dist/index.html still contains a reference to node_modules/");
  }
  fs.writeFileSync(path.join(DIST, "index.html"), distHtml, "utf8");

  // Copy static assets
  for (const name of ["icon.svg", "README.md", "LICENSE"]) {
    const src = path.join(ROOT, name);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(DIST, name));
    }
  }

  // Write self-contained dist/package.json (no dependencies/devDependencies/scripts)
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

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
