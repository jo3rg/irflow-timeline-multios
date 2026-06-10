const updateBaseUrlRaw =
  process.env.IRFLOW_UPDATE_BASE_URL ||
  process.env.TLE_UPDATE_BASE_URL ||
  "";

const updateBaseUrl = updateBaseUrlRaw.replace(/\/+$/, "");
const updateChannel =
  process.env.IRFLOW_UPDATE_CHANNEL ||
  process.env.TLE_UPDATE_CHANNEL ||
  "latest";

const config = {
  appId: "com.dfir.irflow-timeline",
  productName: "IRFlow Timeline",
  mac: {
    category: "public.app-category.developer-tools",
    icon: "assets/icon.icns",
    // The bundled Hayabusa binary (extraResources) is a universal (arm64+x86_64)
    // Mach-O, identical in both the x64 and arm64 sub-builds. @electron/universal
    // refuses to merge an identical Mach-O unless it's explicitly allowed here, so
    // this tells it to copy the (already-fat) binary through as-is. Without this the
    // universal build fails with "not covered by the x64ArchFiles rule".
    x64ArchFiles: "**/hayabusa/hayabusa",
    target: [
      {
        target: "dmg",
        arch: ["universal"],
      },
      {
        target: "zip",
        arch: ["universal"],
      },
    ],
    darkModeSupport: true,
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements: "entitlements.mac.plist",
    entitlementsInherit: "entitlements.mac.plist",
  },
  linux: {
    // Distribute as a portable AppImage (no install required, runs on most modern
    // distros) plus a .deb for Debian/Ubuntu/Mint/Pop!_OS installs. The userData
    // directory is system-standard (XDG ~/.config), and the Hayabusa binary bundled
    // into extraResources needs +x (asarUnpack handles the native module).
    // electron-builder's `linux.icon` only accepts a single string — the filename
    // MUST contain the icon size (e.g. 512x512.png) so the builder can pick the
    // right size per target (AppImage squashfs wants 256+, deb wants 256+).
    icon: "assets/512x512.png",
    category: "Development",
    target: [
      { target: "AppImage", arch: ["x64", "arm64"] },
      { target: "deb", arch: ["x64", "arm64"] },
    ],
    // Make the AppImage and deb self-contained: the bundled Hayabusa binary writes
    // its config / rule cache under userData, so it needs rwx on its own dir, not
    // the read-only /opt tree. extraResources is unpacked by default on Linux.
    executableName: "irflow-timeline",
    artifactName: "IRFlow-Timeline-${version}-${arch}.${ext}",
    synopsis: "DFIR Timeline Analysis",
    description: "High-performance DFIR timeline viewer for CSV, TSV, XLSX, EVTX, Plaso, $MFT, and $J files.",
  },
  win: {
    // NSIS gives a Start-menu / per-user installer (.exe) — the standard
    // distribution for most Windows apps. Portable produces a single-file
    // standalone .exe that runs without installation (no admin needed) — useful
    // for incident-response jump bags or running from a USB stick.
    //
    // The icon is a multi-resolution .ico (16/24/32/48/64/128/256) generated
    // from assets/icon.svg — electron-builder picks the right frame for the
    // installer, the executable, the Start-menu shortcut, and the uninstaller.
    icon: "assets/icon.ico",
    target: [
      { target: "nsis", arch: ["x64", "arm64"] },
      { target: "portable", arch: ["x64", "arm64"] },
    ],
    executableName: "irflow-timeline",
    artifactName: "IRFlow-Timeline-${version}-${arch}.${ext}",
    // SmartScreen: without a code-signing certificate Windows shows an "Unknown
    // publisher" warning. The user (or release workflow) can supply a cert via
    // CSC_LINK / CSC_KEY_PASSWORD env vars and electron-builder will sign
    // automatically. We don't enforce signing here so dev builds still work.
    // (Note: signingHashAlgorithms lives under signtoolOptions in
    // electron-builder >= 24.x; the top-level field still works for now but
    // emits a deprecation warning on every build.)
    signtoolOptions: {
      signingHashAlgorithms: ["sha256"],
    },
  },
  // NSIS installer config — TOP-LEVEL (sibling of win:/mac:/linux:), not nested
  // inside win:. oneClick=false asks for an install path; perMachine=false makes
  // it a per-user install (no UAC prompt) which is what most DFIR analysts
  // running on a corporate image want. The bundled Hayabusa .exe lives under
  // extraResources, which on Windows the installer puts next to the .exe (in
  // the program files dir); Electron's app.getPath("userData") is
  // %APPDATA%\irflow-timeline.
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: "IRFlow Timeline",
    // Don't delete the user's data directory on uninstall — DFIR analysts may
    // have saved sessions / bookmarks / Sigma scan history there.
    deleteAppDataOnUninstall: false,
  },
  afterSign: "scripts/notarize.js",
  electronUpdaterCompatibility: ">=2.16",
  dmg: {
    title: "IRFlow Timeline",
    contents: [
      { x: 130, y: 220 },
      { x: 410, y: 220, type: "link", path: "/Applications" },
    ],
  },
  files: [
    "dist/**/*",
    "electron/**/*",
    "assets/**/*",
  ],
  extraResources: [
    {
      from: "hayabusa",
      to: "hayabusa",
      filter: ["**/*", "!logs/**"],
    },
    {
      from: "tools/bmc-tools",
      to: "tools/bmc-tools",
      filter: ["**/*"],
    },
  ],
  asarUnpack: [
    "node_modules/better-sqlite3/**",
  ],
  directories: {
    output: "release",
  },
  fileAssociations: [
    { ext: "csv", name: "CSV File", role: "Viewer" },
    { ext: "tsv", name: "TSV File", role: "Viewer" },
    { ext: "xlsx", name: "Excel File", role: "Viewer" },
    { ext: "plaso", name: "Plaso File", role: "Viewer" },
    { ext: "evtx", name: "EVTX File", role: "Viewer" },
    { ext: "mft", name: "MFT File", role: "Viewer" },
  ],
};

if (updateBaseUrl) {
  config.publish = [
    {
      provider: "generic",
      url: updateBaseUrl,
      channel: updateChannel,
    },
  ];
}

module.exports = config;
