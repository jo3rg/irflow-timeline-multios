#!/usr/bin/env node
// ensure-electron-prebuild.cjs — Re-extract the better-sqlite3 prebuilt
// native binary for the Electron ABI used by this project.
//
// Why this exists
// ---------------
// `npm install` runs better-sqlite3's postinstall (prebuild-install) and
// gets the Node-ABI prebuild (e.g. node-v127 for Node 22). When you then
// run `electron-builder`, @electron/rebuild is supposed to swap that for
// the Electron-ABI prebuild (e.g. electron-v130 for Electron 33). In
// practice @electron/rebuild sometimes:
//   - times out downloading the Electron-ABI prebuild from GitHub (slow
//     network / CI behind a firewall), then falls back to `node-gyp
//     rebuild` which needs Python + Visual Studio Build Tools;
//   - or runs in a Windows host that has no Python or no MSVC, so the
//     build fails outright.
//
// This script handles three flows, in order:
//   1. If node_modules/better-sqlite3/prebuilds/<electron-abi>.tar.gz
//      already exists (the user pre-staged it for offline use, or a
//      previous prebuild-install run left it there), extract it.
//   2. Otherwise download the tarball from the better-sqlite3 GitHub
//      release matching this project version and extract it.
//   3. If both fail (e.g. offline with no pre-staged tarball), abort
//      with a clear message. NEVER falls back to node-gyp — that path
//      is exactly what we're avoiding here.
//
// Idempotent: re-running is a no-op if build/Release/better_sqlite3.node
// is already present and non-empty.
//
// Usage: node scripts/ensure-electron-prebuild.cjs
// Exit code 0 on success, 1 on failure (caller should abort the build).

"use strict";

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const electronPkg = path.join(root, "node_modules", "electron", "package.json");
const bsqlDir = path.join(root, "node_modules", "better-sqlite3");

function fail(msg, code = 1) {
  console.error(`[ensure-electron-prebuild] ${msg}`);
  process.exit(code);
}

if (!fs.existsSync(electronPkg)) {
  fail(`electron/package.json not found at ${electronPkg} — run \`npm install\` first.`);
}
if (!fs.existsSync(bsqlDir)) {
  fail(`better-sqlite3 not installed — run \`npm install\` first.`);
}

const electronVersion = require(electronPkg).version;
// Canonical Electron-version → ABI map for the last several majors. This
// avoids having to spawn the Electron binary just to read its ABI. Keep
// in sync with https://www.electronjs.org/docs/latest/tutorial/electron-versioning
// (NODE_MODULE_VERSION is bumped on every Electron major).
const ELECTRON_ABI_TABLE = {
  28: 119, 29: 121, 30: 123, 31: 125, 32: 127, 33: 130, 34: 132, 35: 133,
  36: 136, 37: 139, 38: 141, 39: 143, 40: 145, 41: 148, 42: 150, 43: 152,
};
const majorVersion = parseInt(String(electronVersion).split(".")[0], 10);
const abi = ELECTRON_ABI_TABLE[majorVersion];
if (!abi) {
  fail(`Could not determine Electron ABI for version ${electronVersion}. Update ELECTRON_ABI_TABLE in this script.`);
}

const bsqlPkg = require(path.join(bsqlDir, "package.json"));
const bsqlVersion = bsqlPkg.version;
const target = process.platform; // 'win32' | 'linux' | 'darwin'
const arch = process.arch;       // 'x64' | 'arm64' | etc.
console.log(`[ensure-electron-prebuild] electron ${electronVersion} (ABI v${abi})`);
console.log(`[ensure-electron-prebuild] better-sqlite3 ${bsqlVersion} on ${target}-${arch}`);

const tarballName = `better-sqlite3-v${bsqlVersion}-electron-v${abi}-${target}-${arch}.tar.gz`;
const prebuildsDir = path.join(bsqlDir, "prebuilds");
const outDir = path.join(bsqlDir, "build", "Release");
const outFile = path.join(outDir, "better_sqlite3.node");
const tarball = path.join(prebuildsDir, tarballName);

// Idempotency: if the binary is already extracted, don't redo work.
if (fs.existsSync(outFile) && fs.statSync(outFile).size > 0) {
  console.log(`[ensure-electron-prebuild] ${path.relative(root, outFile)} already present; nothing to do`);
  process.exit(0);
}

// 1. Pre-staged local tarball?
fs.mkdirSync(prebuildsDir, { recursive: true });
if (!fs.existsSync(tarball) || fs.statSync(tarball).size === 0) {
  // 2. Download from GitHub release using a small Node http(s) flow
  //    (no external curl dependency). GitHub redirects 302 → release-assets;
  //    Node's `request` (deprecated) auto-follows; we use the modern fetch
  //    via a child process that runs an inline script.
  const url = `https://github.com/WiseLibs/better-sqlite3/releases/download/v${bsqlVersion}/${tarballName}`;
  console.log(`[ensure-electron-prebuild] downloading ${url}`);
  const dlScript = `
    const fs = require("fs");
    const url = process.argv[1];
    const dest = process.argv[2];
    (async () => {
      const res = await fetch(url, { redirect: "follow" });
      if (!res.ok) { console.error("HTTP " + res.status + " " + res.statusText); process.exit(2); }
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(dest, buf);
    })().catch(e => { console.error(e.message); process.exit(3); });
  `;
  try {
    execFileSync(process.execPath, ["-e", dlScript, url, tarball], { stdio: ["ignore", "inherit", "inherit"] });
  } catch (e) {
    fail(
      `Could not download ${tarballName} from GitHub.\n` +
      `To build offline, pre-stage the tarball at ${tarball}\n` +
      `(download it once on a machine with GitHub access, then commit/copy it into the project).`
    );
  }
  if (!fs.existsSync(tarball) || fs.statSync(tarball).size === 0) {
    fail(`Download reported success but ${tarball} is empty or missing.`);
  }
  console.log(`[ensure-electron-prebuild] downloaded ${tarballName} (${fs.statSync(tarball).size} bytes)`);
} else {
  console.log(`[ensure-electron-prebuild] using pre-staged ${tarballName}`);
}

// 3. Extract.
fs.mkdirSync(outDir, { recursive: true });
try {
  // tar is built into Windows 10 1803+, macOS, and every modern Linux.
  execFileSync("tar", ["-xzf", tarball, "-C", bsqlDir], { stdio: ["ignore", "ignore", "pipe"] });
} catch (e) {
  fail(
    `tar extraction failed: ${e.message.split("\n")[0]}\n` +
    `Make sure \`tar\` is on PATH (Windows 10 1803+, macOS, Linux all have it).`
  );
}

if (!fs.existsSync(outFile) || fs.statSync(outFile).size === 0) {
  fail(`Extraction did not produce ${outFile} (tarball may have unexpected layout).`);
}
console.log(`[ensure-electron-prebuild] extracted ${path.relative(root, outFile)} (${fs.statSync(outFile).size} bytes)`);
process.exit(0);
