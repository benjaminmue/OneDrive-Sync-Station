// Client output on disk, per account, with size based rotation.
//
// The supervisor keeps the recent output in memory for the UI. That buffer is
// gone with the container and holds a few thousand lines at most, which is not
// enough to look into what happened yesterday. Every line it records is also
// appended here:
//
//   /config/instances/<id>/logs/client.log      current file
//   /config/instances/<id>/logs/client.log.1    previous
//   /config/instances/<id>/logs/client.log.2    oldest, dropped on next rotation
//
// The files are 0600 like the rest of the account directory: they name every
// synced path. Writing must never interfere with syncing, so a failure is
// reported once per account and otherwise ignored.

import { openSync, writeSync, closeSync, fstatSync, fchmodSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { instanceConfDir } from "./config.js";
import { log } from "./logger.js";

export const LOG_FILE_NAME = "client.log";

/** Rotate once the current file would grow past this. */
export const MAX_LOG_BYTES = 5 * 1024 * 1024;

/** Files kept per account, the current one included. */
export const LOG_FILES_KEPT = 3;

/** @type {Map<string, {fd: number|null, size: number, failed: boolean}>} */
const files = new Map();

/**
 * Directory holding the log files of an instance.
 * @param {string} id Instance id.
 * @returns {string} Absolute path.
 */
export function logDir(id) {
  return join(instanceConfDir(id), "logs");
}

/**
 * Open the current log file of an instance for appending.
 *
 * Only the logs directory is created, never the account directory above it:
 * a line arriving after the account was deleted must not bring it back.
 * @param {string} id Instance id.
 * @returns {{fd: number, size: number}} Open descriptor and current size.
 */
function open(id) {
  const dir = logDir(id);
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
  }
  const fd = openSync(join(dir, LOG_FILE_NAME), "a", 0o600);
  // The mode argument only applies to a new file.
  fchmodSync(fd, 0o600);
  return { fd, size: fstatSync(fd).size };
}

/**
 * Shift the files one place: client.log.1 becomes .2 and so on, the current
 * one becomes .1, and the oldest is removed.
 * @param {string} id Instance id.
 * @returns {void}
 */
function rotate(id) {
  const base = join(logDir(id), LOG_FILE_NAME);
  rmSync(`${base}.${LOG_FILES_KEPT - 1}`, { force: true });
  for (let n = LOG_FILES_KEPT - 2; n >= 1; n--) {
    try {
      renameSync(`${base}.${n}`, `${base}.${n + 1}`);
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
  }
  renameSync(base, `${base}.1`);
}

/**
 * Append text to the log file of an instance, rotating first when it would
 * grow past the limit.
 * @param {string} id Instance id.
 * @param {string} text Complete lines, each ending in a newline.
 * @returns {void}
 */
export function appendLogFile(id, text) {
  if (!text) return;
  let state = files.get(id);
  if (!state) {
    state = { fd: null, size: 0, failed: false };
    files.set(id, state);
  }
  const bytes = Buffer.from(text, "utf8");
  try {
    if (state.fd === null) Object.assign(state, open(id));
    if (state.size > 0 && state.size + bytes.length > MAX_LOG_BYTES) {
      closeSync(state.fd);
      state.fd = null;
      rotate(id);
      Object.assign(state, open(id));
    }
    writeSync(state.fd, bytes);
    state.size += bytes.length;
    state.failed = false;
  } catch (err) {
    if (state.fd !== null) {
      try {
        closeSync(state.fd);
      } catch {
        // Already unusable; the next line opens a fresh one.
      }
      state.fd = null;
    }
    if (!state.failed) {
      state.failed = true;
      log.warn("cannot write client log file", { instance: id, err: err.message });
    }
  }
}

/**
 * Close the log file of an instance. Called when the instance is forgotten.
 * @param {string} id Instance id.
 * @returns {void}
 */
export function closeLogFile(id) {
  const state = files.get(id);
  files.delete(id);
  if (state?.fd !== null && state?.fd !== undefined) {
    try {
      closeSync(state.fd);
    } catch {
      // Nothing left to release.
    }
  }
}
