// Client output on disk: one file per account, rotated by size, 0600.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, rmSync } from "node:fs";
import { join } from "node:path";
import { bootstrap, waitFor } from "./helpers.mjs";

let env;
let logfile;

before(async () => {
  env = await bootstrap();
  logfile = await import("../src/logfile.js");
});

after(async () => {
  await env.supervisor.stopAll();
  env.cleanup();
});

test("the supervisor writes client output to the account's log file", async () => {
  const instance = env.instances.createInstance({ name: "Disk Log", type: "business" });
  env.supervisor.start(instance);
  const file = join(logfile.logDir(instance.id), logfile.LOG_FILE_NAME);
  const written = await waitFor(
    () => existsSync(file) && readFileSync(file, "utf8").includes("Starting monitor mode"),
    10_000
  );
  assert.ok(written, "the client's output reached the file");
  await env.supervisor.stop(instance.id);

  const text = readFileSync(file, "utf8");
  assert.match(text, /^\S+.* Starting monitor mode/m, "each line carries its timestamp");
  assert.ok(text.includes("[station] stopping client"), "station lines are kept as well");
  if (process.platform !== "win32") {
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(logfile.logDir(instance.id)).mode & 0o777, 0o700);
  }
});

test("the file rotates by size and keeps three files", () => {
  const instance = env.instances.createInstance({ name: "Rotation", type: "business" });
  const base = join(logfile.logDir(instance.id), logfile.LOG_FILE_NAME);
  const chunk = `${"x".repeat(1024 * 1024 - 1)}\n`;
  // Four times the limit: enough for three rotations.
  const rounds = Math.ceil((4 * logfile.MAX_LOG_BYTES) / chunk.length);
  for (let i = 0; i < rounds; i++) logfile.appendLogFile(instance.id, chunk);

  for (const name of [base, `${base}.1`, `${base}.2`]) {
    assert.ok(existsSync(name), `${name} exists`);
    assert.ok(statSync(name).size <= logfile.MAX_LOG_BYTES, `${name} stays under the limit`);
  }
  assert.equal(existsSync(`${base}.3`), false, "the oldest file was dropped");
  logfile.closeLogFile(instance.id);
});

test("a line after the account was deleted does not recreate its directory", () => {
  const instance = env.instances.createInstance({ name: "Gone", type: "business" });
  logfile.appendLogFile(instance.id, "first\n");
  env.supervisor.forget(instance.id);
  logfile.closeLogFile(instance.id);
  const dir = env.config.instanceConfDir(instance.id);
  rmSync(dir, { recursive: true, force: true });

  logfile.appendLogFile(instance.id, "late\n");
  assert.equal(existsSync(dir), false);
});
