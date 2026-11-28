// The client's own runtime status, as far as it can be trusted.
//
// From v2.5.12 a client in --monitor mode publishes <confdir>/monitor-status.json:
// whether it is syncing, idle or degraded, how its last cycle ended and how
// many items failed. The client removes the file on an orderly shutdown, but
// not when it is killed or leaves through its internal forceExit(), so a file
// on disk proves nothing by itself. It is only used when it was written by the
// process this station is running for the account right now:
//
//   - the pid in the file is the pid of the supervised child, and
//   - the file was written after that child was started, which rules out a
//     leftover from an earlier container whose client happened to get the same
//     pid, as small pids in a fresh container often do, and
//   - an idle or degraded client has written it within a few monitor
//     intervals. A syncing client only writes at the start and the end of a
//     cycle, and one cycle of a large account can take hours, so that state is
//     not aged out.

import { statSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { instanceConfDir } from "./config.js";

const FILE_NAME = "monitor-status.json";

/** The client writes a few hundred bytes; anything far larger is not its file. */
const MAX_BYTES = 64 * 1024;

/** Tolerance between our clock reading at spawn and the client's at start-up. */
const START_TOLERANCE_MS = 5_000;

/** An idle or degraded client older than this many intervals is not trusted. */
const STALE_INTERVALS = 3;

/** Lower bound on the staleness window, for very short intervals. */
const MIN_STALE_MS = 15 * 60_000;

const STATES = new Set(["starting", "syncing", "idle", "degraded"]);

/**
 * A count from the file, or 0 when it is not a non-negative integer.
 * @param {unknown} value Raw value.
 * @returns {number} The count.
 */
function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/**
 * An ISO timestamp from the file as epoch ms, or null when absent or invalid.
 * @param {unknown} value Raw value.
 * @returns {number|null} Epoch ms.
 */
function time(value) {
  if (typeof value !== "string" || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Read the monitor status of an instance, if the running client published one.
 * @param {string} id Instance id.
 * @param {{running: boolean, pid: number|null, startedAt: number}} runtime Supervisor snapshot.
 * @param {number} [now] Current time, for tests.
 * @returns {{state: string, updatedAt: number, cycleStartedAt: number|null, lastCycle: {result: string, completedAt: number|null, durationSeconds: number}|null, lastSuccessAt: number|null, failures: {download: number, upload: number, recycleBin: number}, reachable: boolean|null}|null}
 *   The status, or null when there is none that belongs to the running client.
 */
export function readMonitorStatus(id, runtime, now = Date.now()) {
  if (!runtime?.running || !runtime.pid) return null;

  let doc;
  try {
    const file = join(instanceConfDir(id), FILE_NAME);
    if (statSync(file).size > MAX_BYTES) return null;
    doc = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // Missing, unreadable, or caught mid-rename. The next refresh tries again.
    return null;
  }

  if (!doc || typeof doc !== "object" || doc.schema_version !== 1) return null;
  if (doc.pid !== runtime.pid) return null;

  const updatedAt = time(doc.updated_at);
  if (updatedAt === null || updatedAt < runtime.startedAt - START_TOLERANCE_MS) return null;

  const state = doc.process?.state;
  if (!STATES.has(state)) return null;

  if (state === "idle" || state === "degraded") {
    const interval = count(doc.mode?.monitor_interval_seconds) * 1000;
    if (now - updatedAt > Math.max(STALE_INTERVALS * interval, MIN_STALE_MS)) return null;
  }

  const cycle = doc.sync?.last_cycle;
  const completedAt = time(cycle?.completed_at);
  const reachability = doc.conditions?.onedrive_reachability;
  return {
    state,
    updatedAt,
    cycleStartedAt: time(doc.process?.current_cycle_started_at),
    lastCycle:
      completedAt === null
        ? null
        : {
            result: typeof cycle.result === "string" ? cycle.result.slice(0, 40) : "unknown",
            completedAt,
            durationSeconds: count(cycle.duration_seconds),
          },
    lastSuccessAt: time(doc.sync?.last_successful_sync_at),
    failures: {
      download: count(cycle?.download_failures),
      upload: count(cycle?.upload_failures),
      recycleBin: count(cycle?.recycle_bin_failures),
    },
    reachable: reachability === "reachable" ? true : reachability === "unreachable" ? false : null,
  };
}
