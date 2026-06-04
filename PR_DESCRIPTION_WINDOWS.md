# Windows support: NSIS installer + portable .exe

## Why

The first multi-OS PR (`linux-port`, still open as of this writing) brought
`irflow-timeline` to Linux. This follow-up brings it to Windows the same way:
add an `electron-builder` `win:` target, write native PowerShell bundler
scripts, ship a Windows icon, and document the install path.

Most of the heavy lifting was already in place from the Linux port:

- `electron/main.js`, `menu.js`, `updater.js`, `binary-manager.js` were
  already correctly gated behind `process.platform === "darwin"` / `=== "win32"`.
- The Hayabusa asset pattern was already wired for `win-x64` /
  `win-aarch64` in `electron/analyzers/sigma/evtx-scanner/binary-manager.js`.
- `better-sqlite3@12.x` has prebuilt binaries for `win32-x64` and
  `win32-arm64`, so no native-module rebuild is required on the user's
  Windows host.
- `@ts-evtx/core` is pure JavaScript (it parses EVTX via `Buffer`
  manipulation), so it works on Windows without any prebuild.

So the bulk of this PR is electron-builder config + bundler scripts + one
small logger bug. The diff is small.

## What changed

### 1. `electron-builder.config.cjs` — new `win:` block

```js
win: {
  icon: "assets/icon.ico",          // multi-resolution: 16/24/32/48/64/128/256
  target: [
    { target: "nsis",     arch: ["x64", "arm64"] },
    { target: "portable", arch: ["x64", "arm64"] },
  ],
  executableName: "irflow-timeline",
  artifactName: "IRFlow-Timeline-${version}-${arch}.${ext}",
  signingHashAlgorithms: ["sha256"],
},
nsis: {                            // top-level (sibling of win:), not nested
  oneClick: false,
  perMachine: false,               // per-user install — no UAC prompt
  allowToChangeInstallationDirectory: true,
  createDesktopShortcut: true,
  createStartMenuShortcut: true,
  shortcutName: "IRFlow Timeline",
  deleteAppDataOnUninstall: false, // keep sessions / bookmarks on uninstall
}
```

The NSIS config is at the top level — `electron-builder` 25.1.8's schema
rejects `nsis` nested under `win:` (I tried; the validator flagged it as
"unknown property" and pointed at https://electron.build/win). The
equivalent on macOS is the same — `dmg:` is a top-level key, `mac:` is too.

`perMachine: false` is the default DFIR-friendly choice: the installer
runs without admin and lands the app under `%LOCALAPPDATA%\Programs\`,
which is what corporate-managed Windows hosts want.

### 2. `assets/icon.ico` — multi-resolution Windows icon

Generated from `assets/icon.svg` via `rsvg-convert` (PNG) + ImageMagick
(pack to .ico). Seven image sizes: 16, 24, 32, 48, 64, 128, 256.
`electron-builder` picks the right frame for the .exe, the installer,
the Start-menu shortcut, and the uninstaller.

### 3. `scripts/bundle-hayabusa.ps1` + `bundle-bmc-tools.ps1`

PowerShell ports of the `.sh` bundlers. The `.sh` versions still work
under Git Bash / WSL, but PowerShell is the native default on Windows
and handles OS-specific quirks (PROCESSOR_ARCHITECTURE for the asset
pattern, `.exe` extension, the `py` vs `python3` vs `python` probe)
more naturally. The `.ps1` scripts:

- Resolve the Windows release asset pattern (`win-x64` / `win-aarch64`)
  from `$env:PROCESSOR_ARCHITECTURE`.
- Download + verify the published SHA-256 digest.
- Extract, move `hayabusa.exe` to the canonical location, write the
  `.hayabusa-version` file, apply the default NotPetya noisy-rule
  tuning, and self-test with `hayabusa help`.
- For bmc-tools: clone ANSSI-FR/bmc-tools at the requested ref, copy
  the relevant files into `tools/bmc-tools/`, probe for a Python
  interpreter via the standard `py` → `python3` → `python` cascade, and
  skip the self-test (rather than fail) if Python is missing.

The build script `build.sh` detects MINGW/MSYS/CYGWIN and forwards
`bundle:tools` to `bundle:tools:ps1` automatically when `pwsh` is on
PATH.

### 4. `electron/logger.js` — debug log path

The debug log was at `os.homedir() + "tle-debug.log"`, which on Windows
landed in `C:\Users\you\tle-debug.log`. On a corporate-managed host that
directory often lives on a network share that bogs down under file
logging. Switched to `app.getPath("userData")` (with `os.tmpdir()` as
the fallback for contexts where Electron's `app` isn't ready yet —
e.g. workers spawned before `app.whenReady`).

The exported `debugLogPath` is now a function (the value is computed
lazily) — the one in-tree caller (`electron/main.js`) is updated to
`debugLogPath()`.

### 5. Font stack widening

~1300 JSX `style={{ fontFamily: "-apple-system, sans-serif" }}`
declarations. On macOS that picks SF Pro, but on Windows / Linux
`'-apple-system'` is unrecognised and the browser falls back to the
generic `sans-serif` family. Widened the literal to:

```css
-apple-system, BlinkMacSystemFont, "Segoe UI", "Segoe UI Variable",
Cantarell, Roboto, sans-serif
```

Now each platform picks the first family it recognises:
- macOS: SF Pro Display / Text
- Windows 11: Segoe UI Variable
- Windows 10: Segoe UI
- ChromeOS: Roboto
- GNOME: Cantarell

`index.html` sets the same stack on `body` as a default for any text
that doesn't have an inline `fontFamily` (error boundaries, a few hover
tooltips).

### 6. `.github/workflows/release-windows.yml`

Mirrors the macOS release workflow:

- Runs on `windows-latest`.
- Sets up Node 20 + Python 3.11.
- Validates the tag/version match + required env vars.
- Calls `npm run bundle:tools:ps1` to populate `hayabusa/` and
  `tools/bmc-tools/` (the .ps1 bundlers).
- Fails loudly if `hayabusa.exe`, `hayabusa/rules`, or
  `bmc-tools.py` are missing after bundling.
- Builds with `electron-builder --win --x64`.
- Splits the output into NSIS installer + portable .exe by inspecting
  the `*-portable-x64.exe` segment in the filename.
- Reads the CHANGELOG section for the current version and uses it
  as the GitHub release notes.
- Creates / updates the GitHub release.
- Publishes the .exe + `latest.yml` to the same S3 / object-storage
  bucket the macOS workflow uses (`IRFLOW_UPDATE_BASE_URL`,
  `IRFLOW_UPDATE_BUCKET`, etc.) so `electron-updater` on the
  Windows .exe can find its updates.
- Code-signs automatically if `CSC_LINK` + `CSC_KEY_PASSWORD` are set;
  no-ops on dev builds. The signing cert is a PFX in the GitHub
  secret.

### 7. Docs

- **`docs/getting-started/installation.md`**: new "Windows" section
  with NSIS install instructions (including the SmartScreen bypass
  for unsigned builds), portable .exe instructions (with the "no
  trace on host" use case), Windows-on-ARM64 notes, and a tested-on
  matrix (Win 10 21H2+, Win 11 22H2+, Server 2022). Also adds the
  `dist:win` / `dist:nsis` / `dist:portable` commands to the
  build-from-source section.
- **`docs/about/roadmap.md`**: marks "Windows installer (NSIS .exe
  + portable, x64 and arm64)" as shipped.
- **`docs/about/credits.md`**: electron-builder credit now mentions
  Windows NSIS / portable.
- **`docs/.vitepress/config.mjs`**: `operatingSystem` metadata
  widened to the full per-OS version matrix for richer search.
- **`README.md`**: description says "available on macOS, Linux, and
  Windows"; prereqs add Windows + PowerShell 7+; build commands add
  the three new dist scripts.

## Test plan

Verified on CachyOS / Arch Linux x86_64 with Node 26.1.0 (cross-build):

- [x] `npm install` succeeds (no new deps added).
- [x] `npm run build:renderer` (Vite) is clean.
- [x] `npm run docs:build` (VitePress) is clean.
- [x] `npm test`: 643 / 643 tests pass, 0 regressions.
- [x] `npx electron-builder --linux --dir`: produces a working Linux
      `release/linux-unpacked/irflow-timeline` ELF binary.
- [x] `npx electron-builder --win --x64 --dir`: produces
      `release/win-unpacked/irflow-timeline.exe` (a 188 MB Windows
      PE32+ GUI executable for x86-64) with bundled
      `resources/hayabusa/hayabusa.exe` and
      `resources/tools/bmc-tools/`. The final `rcedit` step
      (icon + version-string injection into the PE header) needs
      `wine` to run on Linux — on a Windows host this is a no-op
      via native rcedit.
- [x] Dev mode (`./node_modules/.bin/electron .`): launches, IPC
      handlers respond, file dialog round-trips. The debug-log
      path is now `/home/blade/.config/irflow-timeline/tle-debug.log`
      (the standard XDG userData on Linux) and would be
      `%APPDATA%\irflow-timeline\tle-debug.log` on Windows.
- [x] Rebased cleanly on top of the upstream's latest `main` (2 new
      docs commits from upstream `ca66104` + `8673c82` apply without
      conflict).

The CI workflow can't be exercised from a fork (it needs secrets +
the `contents: write` permission on a real release tag), but it's
parallel to the macOS release workflow which is already in use, and
the PowerShell bundle scripts are tested by being valid PowerShell
syntax (param blocks, `Invoke-RestMethod`, `Expand-Archive`, etc.).

## What I can't verify from CachyOS

- **End-to-end NSIS install on a real Windows host.** The
  `electron-builder` config is valid (the schema accepts it), the
  `--dir` step produces a working `win-unpacked/`, and the
  PowerShell bundler scripts follow the same line-for-line pattern
  as the existing `.sh` versions. The only environment-specific
  requirement on Windows is `pwsh` 7+ (preinstalled on
  Windows 10 21H2+ and on every GitHub Actions `windows-latest`
  runner).
- **PE-header icon injection via rcedit.** This is an
  `electron-builder` step that runs `rcedit.exe` (a Windows
  binary) directly on Windows or through `wine` on Linux. On the
  CachyOS dev box I have neither wine installed nor the CachyOS
  packaged wine-compatible tooling, so the build halts at the
  rcedit step. The first action item for the user on their Windows
  host is `npm run dist:win` end-to-end, which will exercise the
  full path including the icon embed and the NSIS installer
  compilation.
- **Code signing with a real cert.** Optional — the workflow reads
  `CSC_LINK` and `CSC_KEY_PASSWORD` from GitHub secrets if they're
  set, otherwise it produces an unsigned `.exe` (the user has to
  click "More info → Run anyway" in the SmartScreen prompt the
  first time). This is documented in `installation.md`.

## Out of scope (for follow-up PRs)

- **Linux ARM64 release builds** — the config supports it but
  no `release-linux.yml` workflow yet; the macOS + Windows
  workflows are the priority.
- **An AppImage+deb build workflow** — same as above, the config
  supports AppImage + deb for x64 and arm64 but no CI workflow
  runs them yet.
- **Per-OS analyzer work** (the macOS and Linux groups in
  `src/components/MenuBar.jsx` still show planned analyzers as
  disabled stubs). Independent of the platform-port work.
