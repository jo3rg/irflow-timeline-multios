/**
 * logger.js — Shared debug trace logger for IRFlow Timeline
 *
 * Single instance: one buffer, one flush timer, one exit hook.
 * All modules (main.js, db.js, parser.js) share this to avoid
 * 3 independent timers racing on the same log file.
 */

const path = require("path");
const fs = require("fs");
const os = require("os");

// Lazily resolved: app.getPath("userData") throws until app is ready on macOS/Linux,
// and isn't safe to call at module-import time when this module is required from
// preload / worker contexts. The userData path differs per OS:
//   macOS:   ~/Library/Application Support/irflow-timeline/
//   Linux:   ~/.config/irflow-timeline/
//   Windows: %APPDATA%\irflow-timeline\
// os.tmpdir() is a safe fallback for very early import (e.g. workers spawned
// before app is ready) — the file gets rotated/moved by Electron on first use.
let _debugLogPath = null;
function resolveDebugLogPath() {
  if (_debugLogPath) return _debugLogPath;
  try {
    const { app } = require("electron");
    if (app && typeof app.getPath === "function") {
      _debugLogPath = path.join(app.getPath("userData"), "tle-debug.log");
      return _debugLogPath;
    }
  } catch {}
  _debugLogPath = path.join(os.tmpdir(), "tle-debug.log");
  return _debugLogPath;
}
function getDebugLogPath() { return resolveDebugLogPath(); }

// Rotate on startup: truncate if >5 MB to prevent unbounded growth
try {
  const p = resolveDebugLogPath();
  if (fs.existsSync(p) && fs.statSync(p).size > 5 * 1024 * 1024) fs.writeFileSync(p, "");
} catch {}

let _logBuf = [];
let _flushPending = false;

function dbg(tag, msg, data) {
  const ts = new Date().toISOString();
  const line = `[${ts}] [${tag}] ${msg}${data !== undefined ? " " + JSON.stringify(data, null, 0) : ""}`;
  console.error(line);
  _logBuf.push(line);
  if (_logBuf.length >= 50) _flushLog();
}

function _flushLog() {
  if (!_logBuf.length || _flushPending) return;
  _flushPending = true;
  const chunk = _logBuf.join("\n") + "\n";
  _logBuf = [];
  fs.appendFile(resolveDebugLogPath(), chunk, () => { _flushPending = false; });
}

function _flushLogSync() {
  if (!_logBuf.length) return;
  try { fs.appendFileSync(resolveDebugLogPath(), _logBuf.join("\n") + "\n"); } catch {}
  _logBuf = [];
}

// unref() so the flush timer never blocks process shutdown — critical for tests
// running under `node --test`, and harmless in Electron where the main process
// exits via app.quit().
setInterval(_flushLog, 2000).unref();
process.on("exit", _flushLogSync);

module.exports = { dbg, debugLogPath: getDebugLogPath };
