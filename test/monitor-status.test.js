// The client's monitor-status.json, and when the station may believe it.
//
// The client leaves the file behind when it is killed or leaves through
// forceExit(), and a fresh container hands out the same small pids again. A
// file is only shown when the running child wrote it, after it was started.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { bootstrap, waitFor } from "./helpers.mjs";

let env;
let instance;
let readMonitorStatus;
let file;

/**
 * A status document shaped like the one client v2.5.12 writes.
 * @param {object} over Values to override.
 * @returns {object} The document.
 */
function doc(over = {}) {
  return {
    schema_version: 1,
    application: "onedrive",
    pid: over.pid,
    mode: { monitor: true, monitor_interval_seconds: 300 },
    process: {
      state: over.state ?? "idle",
      current_cycle_started_at: over.cycleStartedAt ?? "",
    },
    sync: {
      last_successful_sync_at: "2026-11-28T10:00:00Z",
      last_cycle: {
        started_at: "2026-11-28T09:59:00Z",
        completed_at: "2026-11-28T10:00:00Z",
        result: over.result ?? "success",
        duration_seconds: 60,
        download_failures: over.downloadFailures ?? 0,
        upload_failures: 0,
        recycle_bin_failures: 0,
      },
    },
    conditions: { onedrive_reachability: "reachable", system_time: "valid" },
    updated_at: over.updatedAt ?? new Date().toISOString(),
  };
}

const write = (d) => writeFileSync(file, JSON.stringify(d));

before(async () => {
  env = await bootstrap();
  ({ readMonitorStatus } = await import("../src/monitorstatus.js"));
  instance = env.instances.createInstance({ name: "Status", type: "business" });
  writeFileSync(env.instances.refreshTokenPath(instance), "token\n");
  file = join(env.config.instanceConfDir(instance.id), "monitor-status.json");
  env.supervisor.start(instance);
  assert.ok(await waitFor(() => env.supervisor.status(instance.id).running));
});

after(async () => {
  await env.supervisor.stopAll();
  env.cleanup();
});

test("the running client's file is read", () => {
  const runtime = env.supervisor.status(instance.id);
  write(doc({ pid: runtime.pid, state: "degraded", result: "partial_failure", downloadFailures: 2 }));
  const status = readMonitorStatus(instance.id, runtime);
  assert.equal(status.state, "degraded");
  assert.equal(status.lastCycle.result, "partial_failure");
  assert.equal(status.failures.download, 2);
  assert.equal(status.reachable, true);
});

test("a file from another pid is ignored", () => {
  const runtime = env.supervisor.status(instance.id);
  write(doc({ pid: runtime.pid + 1 }));
  assert.equal(readMonitorStatus(instance.id, runtime), null);
});

test("a file written before the child started is ignored, even with its pid", () => {
  const runtime = env.supervisor.status(instance.id);
  write(doc({ pid: runtime.pid, updatedAt: new Date(runtime.startedAt - 60_000).toISOString() }));
  assert.equal(readMonitorStatus(instance.id, runtime), null);
});

test("an idle status older than three intervals is stale, a syncing one is not", () => {
  const runtime = env.supervisor.status(instance.id);
  write(doc({ pid: runtime.pid, state: "idle" }));
  const later = Date.now() + 16 * 60_000;
  assert.equal(readMonitorStatus(instance.id, runtime, later), null);

  write(doc({ pid: runtime.pid, state: "syncing", cycleStartedAt: new Date().toISOString() }));
  assert.equal(readMonitorStatus(instance.id, runtime, later + 3_600_000).state, "syncing");
});

test("nothing is shown without a running client, a file, or valid JSON", () => {
  const runtime = env.supervisor.status(instance.id);
  write(doc({ pid: runtime.pid }));
  assert.equal(readMonitorStatus(instance.id, { ...runtime, running: false, pid: null }), null);

  writeFileSync(file, "{ not json");
  assert.equal(readMonitorStatus(instance.id, runtime), null);

  rmSync(file);
  assert.equal(readMonitorStatus(instance.id, runtime), null);
});

test("a stopped client's leftover file is not reported", async () => {
  const runtime = env.supervisor.status(instance.id);
  write(doc({ pid: runtime.pid }));
  await env.supervisor.stop(instance.id);
  assert.equal(readMonitorStatus(instance.id, env.supervisor.status(instance.id)), null);
});
