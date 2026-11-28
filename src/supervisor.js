// Process supervision for the running sync clients.
//
// One child process per instance, started with --monitor so the client keeps
// syncing on its own. The supervisor owns the lifecycle: start, stop, restart,
// automatic restart after an unexpected exit, and the log tail the UI reads.
//
// A single container running N clients is intentional: the alternative, one
// container per account, would mean handing this container the Docker socket,
// which is a far larger privilege than running N child processes.
//
// Every lifecycle operation that ends a process returns a promise that settles
// when the process is actually gone. Callers depend on that: a sign-in or a
// logout must never run while a monitor still holds the same config directory,
// because both would touch the same item database and the same refresh token.

import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { createRingBuffer } from "./ringbuffer.js";
import { appendLogFile, closeLogFile } from "./logfile.js";
import { baseArgs, clientCommand } from "./onedrive.js";
import { localTimestamp } from "./time.js";
import { log } from "./logger.js";

/** Emits `log` and `state` events so the API can stream them to the browser. */
export const events = new EventEmitter();

// The API opens one listener pair per connected browser. The default limit of
// ten would print a leak warning from the eleventh open tab onwards, which is a
// perfectly normal number of viewers for a household.
events.setMaxListeners(100);

/**
 * Local files the client refuses to upload because the folder selection does
 * not cover them.
 *
 * The client distinguishes the two directions in its output, and only this one
 * is worth reporting. "Skipping path" is a remote item the selection leaves
 * alone, which is the entire purpose of having a selection. "Skipping file" is
 * a file sitting on this server that will never reach OneDrive, and nothing
 * else tells the user that it is unprotected.
 */
const LOCAL_SKIP_LINE = /Skipping file - excluded by sync_list config:\s*(.+?)\s*$/gm;

/** Upper bound on remembered skips, so a large mismatch cannot grow without end. */
const MAX_LOCAL_SKIPS = 500;

/** An exit within this window after start counts as a failed start. */
const STARTUP_GRACE_MS = 20_000;

/**
 * The client found no usable sign-in and asks for a new one. In monitor mode it
 * then prints a device code nobody sees, waits fifteen minutes for it, exits
 * and is restarted into the same wait, while the process counts as running.
 * The repeated "Still pending" line is included so a prompt split across two
 * output chunks is still caught a few seconds later. Anchored to whole lines
 * as the client writes them: a synced file may be named after any of these
 * phrases, and its path in an ordinary log line must not stop a healthy client.
 *
 * A token that is not empty but refused by Microsoft takes a different path:
 * the client prints one of the "--reauth" errors of its
 * handleClientUnauthorised() and exits. Restarting cannot help either, so it
 * is treated the same way.
 */
const SIGN_IN_PROMPT =
  /^(?:RefreshToken file exists but is empty: |Please authorise this application by visiting the following |\[\d+m \d+s remaining\] Still pending authorisation \.\.\.$|ERROR: (?:You will need to issue a --reauth |Check your configuration as (?:your existing refresh_token generated an invalid request|it may be invalid|your refresh_token may be empty or invalid)\. You (?:may|will) need to issue a --reauth ))/;

/** Longer than any prompt line; a partial line beyond this is not one. */
const MAX_PROMPT_LINE = 4096;

/**
 * Feed for one output stream that reports whether a complete line is a sign-in
 * prompt. Pipe chunks end anywhere, also in the middle of a line, so matching a
 * chunk would take the rest of a file name for the start of a line. Incomplete
 * lines are carried over to the next chunk instead.
 * @returns {(chunk: string) => boolean} True when the chunk completed a prompt line.
 */
export function promptLineWatcher() {
  let partial = "";
  let overlong = false;
  return (chunk) => {
    const lines = (partial + chunk).split(/\r?\n/);
    partial = lines.pop();
    // The tail of an overlong line is not the start of one.
    if (overlong && lines.length) {
      lines.shift();
      overlong = false;
    }
    if (partial.length > MAX_PROMPT_LINE) {
      partial = "";
      overlong = true;
    }
    return lines.some((line) => SIGN_IN_PROMPT.test(line));
  };
}

/**
 * The client's own exit codes for "a resync is required" (EXIT_RESYNC_REQUIRED
 * in its util.d). It reports this and stops whenever its configuration file
 * changed since the last run, which includes the very first run after a
 * sign-in, when there is no previous configuration to compare against.
 *
 * From v2.5.12, the version the image ships, the code is 78 (EX_CONFIG), which
 * the client also uses when its item database schema does not match. Up to
 * v2.5.11 it was 126. Both are accepted, so an image built against the older
 * client still has its demands granted rather than restarting endlessly
 * without --resync.
 *
 * This is a request, not a crash: the answer is to start again with --resync
 * rather than to back off and retry the same thing.
 */
const EXIT_RESYNC_REQUIRED = new Set([126, 78]);

/** How long to wait before the automatic restart that carries the resync. */
const RESYNC_RECOVERY_DELAY_MS = 1000;

/** Backoff bounds for automatic restarts after a failed start. */
const RESTART_BASE_MS = 5_000;
const RESTART_MAX_MS = 300_000;

/** How long a stopping client may take to exit before it is killed. */
const STOP_GRACE_MS = 15_000;

/**
 * @typedef {object} RunnerState
 * @property {import("node:child_process").ChildProcess|null} child Running process, if any.
 * @property {boolean} wantRunning Whether the supervisor should keep it alive.
 * @property {boolean} intentionalRestart Whether the current stop is a restart we asked for.
 * @property {number} startedAt Epoch ms of the last start.
 * @property {number} failures Consecutive failed starts, drives the backoff.
 * @property {NodeJS.Timeout|null} restartTimer Pending restart.
 * @property {NodeJS.Timeout|null} killTimer Pending forced kill.
 * @property {{code: number|null, signal: string|null, at: number}|null} lastExit Last exit info.
 * @property {boolean} resyncPending Whether the next start must add --resync.
 * @property {boolean} resyncRecoveryUsed Whether the one-shot resync recovery was already spent.
 * @property {boolean} stopRequested Whether this supervisor asked the client to stop.
 * @property {boolean} held Whether the client must not be started, see hold().
 * @property {boolean} signInRequired Whether the client was stopped because it asked for a new sign-in.
 * @property {Array<() => void>} exitWaiters Resolvers waiting for the process to be gone.
 * @property {Set<string>} localSkips Local paths the selection excludes from upload.
 * @property {ReturnType<typeof createRingBuffer>} buffer Recent client output.
 */

/** @type {Map<string, RunnerState>} */
const runners = new Map();

/**
 * Fetch or lazily create the runner state of an instance.
 * @param {string} id Instance id.
 * @returns {RunnerState} The runner state.
 */
function runnerFor(id) {
  let state = runners.get(id);
  if (!state) {
    state = {
      child: null,
      held: false,
      signInRequired: false,
      wantRunning: false,
      intentionalRestart: false,
      startedAt: 0,
      failures: 0,
      restartTimer: null,
      killTimer: null,
      lastExit: null,
      resyncPending: false,
      resyncRecoveryUsed: false,
      stopRequested: false,
      exitWaiters: [],
      localSkips: new Set(),
      // Deliberately large. One resync of an account with a folder selection
      // prints a "Skipping path" line per excluded item, well over a hundred on
      // a modest account, which would push everything worth reading out of a
      // smaller buffer within seconds.
      buffer: createRingBuffer(3000),
    };
    runners.set(id, state);
  }
  return state;
}

/**
 * Append client output to an instance log and notify subscribers.
 *
 * The chunk is split into lines and timestamped here, so the live stream and
 * the buffered log the UI fetches on open carry exactly the same shape. Sending
 * the raw chunk instead would give subscribers multi-line blobs without a
 * timestamp, and the two views would not line up. The same lines go to the
 * rotated log file on disk, which outlives the buffer and the container.
 *
 * @param {string} id Instance id.
 * @param {string} chunk Raw client output, possibly several lines.
 * @returns {void}
 */
function record(id, chunk) {
  const state = runnerFor(id);
  for (const match of String(chunk).matchAll(LOCAL_SKIP_LINE)) {
    if (state.localSkips.size < MAX_LOCAL_SKIPS) state.localSkips.add(match[1]);
  }
  let text = "";
  for (const line of String(chunk).split(/\r?\n/)) {
    if (!line) continue;
    const entry = { ts: localTimestamp(), line };
    state.buffer.pushEntry(entry);
    events.emit("log", { id, ...entry });
    text += `${entry.ts} ${line}\n`;
  }
  appendLogFile(id, text);
}

/**
 * Append a line to an instance log from outside the supervisor.
 *
 * Used by the discovery run, which is not a supervised client but whose output
 * belongs in the same place: the user watches one log per account, not one per
 * kind of task.
 *
 * @param {string} id Instance id.
 * @param {string} chunk Text to record.
 * @returns {void}
 */
export function appendLog(id, chunk) {
  record(id, chunk);
}

/**
 * Notify subscribers that the state of an instance changed.
 * @param {string} id Instance id.
 * @returns {void}
 */
function announce(id) {
  events.emit("state", { id, ...status(id) });
}

/**
 * Clear a pending timer field on the runner state.
 * @param {RunnerState} state Runner state.
 * @param {"restartTimer"|"killTimer"} field Which timer to clear.
 * @returns {void}
 */
function clearTimer(state, field) {
  if (state[field]) {
    clearTimeout(state[field]);
    state[field] = null;
  }
}

/**
 * Release everyone waiting for this instance's process to be gone.
 * @param {RunnerState} state Runner state.
 * @returns {void}
 */
function releaseExitWaiters(state) {
  const waiters = state.exitWaiters.splice(0);
  for (const resolve of waiters) resolve();
}

/**
 * Start the monitor process of an instance.
 *
 * Idempotent: starting an already running instance is a no-op, so the UI can
 * call it without tracking state itself.
 *
 * @param {object} instance Instance record.
 * @param {{resync?: boolean}} [opts] Whether this start performs a resync.
 * @returns {void}
 */
export function start(instance, opts = {}) {
  const state = runnerFor(instance.id);
  if (opts.resync) state.resyncPending = true;
  state.wantRunning = true;
  state.signInRequired = false;
  if (state.child) return;
  clearTimer(state, "restartTimer");
  spawnClient(instance);
}

/**
 * Spawn the client process for an instance and wire up its output.
 * @param {object} instance Instance record.
 * @returns {void}
 */
function spawnClient(instance) {
  const state = runnerFor(instance.id);
  // Every start ends up here: Start, restart, the backoff timer and the resync
  // recovery. A held account defers all of them until it is released.
  if (state.held) {
    record(instance.id, "[station] start deferred until the folder listing is done");
    announce(instance.id);
    return;
  }
  const args = [...baseArgs(instance), "--monitor", "--verbose"];

  // A resync is a one-shot request: it applies to this start only, and
  // --resync-auth answers the confirmation the client would otherwise wait for
  // forever in a container without a terminal.
  const resyncing = state.resyncPending;
  if (resyncing) {
    args.push("--resync", "--resync-auth");
    state.resyncPending = false;
  }

  // Cleared per run: the answer belongs to the selection in force right now.
  state.localSkips.clear();

  const invocation = clientCommand(args);
  const child = spawn(invocation.command, invocation.args, { stdio: ["ignore", "pipe", "pipe"] });
  state.child = child;
  state.startedAt = Date.now();
  state.lastExit = null;

  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  const watch = (stream) => {
    const isPrompt = promptLineWatcher();
    stream.on("data", (chunk) => {
      record(instance.id, chunk);
      // A client refusing its token prints the error and exits at once, so
      // the last output can arrive after the exit was handled and a restart
      // armed. With no newer process running it is still this client's word.
      const current = state.child === child || state.child === null;
      if (isPrompt(chunk) && current && !state.signInRequired) signInLost(instance.id);
    });
  };
  watch(child.stdout);
  watch(child.stderr);

  // A spawn that never gets off the ground emits 'error' and 'close', but no
  // 'exit'. Without handling it here the runner would keep a child reference
  // that can never be cleared, and the instance would report itself as running
  // forever while doing nothing. Common causes are a missing binary and, in a
  // container that hit its process or memory limit, EAGAIN or ENOMEM.
  child.on("error", (err) => {
    record(instance.id, `[station] failed to start client: ${err.message}`);
    log.error("client spawn failed", { instance: instance.id, err: err.message });
    if (state.child === child) handleGone(instance, null, null, { spawnFailed: true });
  });

  child.on("exit", (code, signal) => {
    if (state.child === child) handleGone(instance, code, signal, {});
  });

  if (resyncing) record(instance.id, "[station] starting with --resync");
  log.info("client started", { instance: instance.id, pid: child.pid, resync: resyncing });
  announce(instance.id);
}

/**
 * Stop a client that asks for a new sign-in instead of syncing.
 *
 * Nothing in a container can answer that prompt, so the account is stopped and
 * reported as needing a sign-in rather than left to wait and restart. The stop
 * is a requested one: it does not count as a failure and arms no restart.
 * @param {string} id Instance id.
 * @returns {void}
 */
function signInLost(id) {
  const state = runnerFor(id);
  state.signInRequired = true;
  state.wantRunning = false;
  state.failures = 0;
  state.resyncPending = false;
  clearTimer(state, "restartTimer");
  record(id, "[station] the client has no valid sign-in and is waiting for a new one, stopping it; sign the account in again");
  log.warn("client lost its sign-in", { instance: id });
  signalStop(state, id);
  announce(id);
}

/**
 * Handle a client that is gone, whether it exited or never started.
 * @param {object} instance Instance record.
 * @param {number|null} code Exit code.
 * @param {string|null} signal Terminating signal.
 * @param {{spawnFailed?: boolean}} opts Whether the process failed to spawn at all.
 * @returns {void}
 */
function handleGone(instance, code, signal, opts) {
  const state = runnerFor(instance.id);
  const ranFor = Date.now() - state.startedAt;
  const wasIntentional = state.intentionalRestart;

  state.child = null;
  state.intentionalRestart = false;
  state.lastExit = {
    code,
    signal,
    at: Date.now(),
    spawnFailed: Boolean(opts.spawnFailed),
    requested: state.stopRequested,
  };
  state.stopRequested = false;
  clearTimer(state, "killTimer");
  releaseExitWaiters(state);

  if (!opts.spawnFailed) {
    record(
      instance.id,
      `[station] client exited (code ${code ?? "none"}, signal ${signal ?? "none"})`
    );
    log.info("client exited", { instance: instance.id, code, signal, ranFor });
  }

  if (!state.wantRunning) {
    announce(instance.id);
    return;
  }

  // The client asked for a resync instead of failing. Grant it once and start
  // again straight away: backing off would only repeat the same request, which
  // is what makes an account look permanently broken after any configuration
  // change. Granting it only once keeps a client that asks again from looping,
  // and the counter resets as soon as a start survives the grace period.
  if (EXIT_RESYNC_REQUIRED.has(code)) {
    // The client asks again for what it was just given. Granting it once more
    // immediately would spin, so this backs off like any other failed start,
    // but it keeps asking WITH --resync: restarting without it can only produce
    // the same refusal, which used to leave the account restarting forever and
    // never doing the one thing the client was asking for.
    const repeated = state.resyncRecoveryUsed;
    state.resyncRecoveryUsed = true;
    state.resyncPending = true;
    state.failures = repeated ? state.failures + 1 : 0;

    const delay = repeated
      ? Math.min(RESTART_BASE_MS * 2 ** (state.failures - 1), RESTART_MAX_MS)
      : RESYNC_RECOVERY_DELAY_MS;

    record(
      instance.id,
      repeated
        ? `[station] the client still requires a resync, retrying with --resync in ${Math.round(delay / 1000)}s`
        : "[station] the client requires a resync, restarting with --resync"
    );
    log.info("resync required by client", { instance: instance.id, repeated });
    clearTimer(state, "restartTimer");
    state.restartTimer = setTimeout(() => {
      state.restartTimer = null;
      if (state.wantRunning) spawnClient(instance);
    }, delay);
    announce(instance.id);
    return;
  }

  // Exiting quickly after a start means the client could not do its job at all
  // (bad config, expired authorisation, no network). Backing off keeps a broken
  // instance from spinning. A restart we asked for is excluded: without that,
  // saving the folder selection a few times in a row would look like a crash
  // loop and push the instance into a five minute backoff.
  const failedStart = !wasIntentional && (opts.spawnFailed || ranFor < STARTUP_GRACE_MS);
  state.failures = failedStart ? state.failures + 1 : 0;
  // A start that survived the grace period proves the client is working again,
  // so the one-shot resync recovery is available for the next configuration
  // change instead of being spent for the lifetime of the container.
  if (!failedStart) state.resyncRecoveryUsed = false;
  const delay = failedStart
    ? Math.min(RESTART_BASE_MS * 2 ** (state.failures - 1), RESTART_MAX_MS)
    : RESTART_BASE_MS;

  record(instance.id, `[station] restarting in ${Math.round(delay / 1000)}s`);
  clearTimer(state, "restartTimer");
  state.restartTimer = setTimeout(() => {
    state.restartTimer = null;
    if (state.wantRunning) spawnClient(instance);
  }, delay);
  announce(instance.id);
}

/**
 * Ask a running child to stop and force the issue if it does not.
 *
 * SIGINT first: the client treats it as a shutdown request and closes its item
 * database cleanly. Only a client that ignores it is killed, so an interrupted
 * transfer cannot leave the database inconsistent.
 *
 * @param {RunnerState} state Runner state holding the child.
 * @param {string} id Instance id, for the log line.
 * @returns {void}
 */
function signalStop(state, id) {
  const child = state.child;
  if (!child) return;
  // Recorded so the exit can be told apart from a crash. The client handles
  // SIGINT itself and then exits with code 130, so the exit looks like an
  // ordinary non-zero code and cannot be recognised by the code alone.
  state.stopRequested = true;
  child.kill("SIGINT");
  clearTimer(state, "killTimer");
  state.killTimer = setTimeout(() => {
    if (state.child === child) {
      record(id, "[station] client did not stop in time, killing it");
      child.kill("SIGKILL");
    }
  }, STOP_GRACE_MS);
}

/**
 * Stop the client of an instance and wait until it is really gone.
 *
 * The returned promise is the contract callers rely on before they touch the
 * instance's config directory: a resolved promise means no client process of
 * this instance is running any more.
 *
 * @param {string} id Instance id.
 * @returns {Promise<void>} Resolves once no process is running.
 */
export function stop(id) {
  const state = runnerFor(id);
  state.wantRunning = false;
  state.failures = 0;
  // A sign-in starts with a stop, and so does anything else the user does
  // about the account; the notice has done its job by then.
  state.signInRequired = false;
  // A queued resync belongs to the run that was just cancelled. Keeping it
  // would silently turn the user's next plain "start" into a resync, and
  // --resync-auth would auto-answer the very confirmation that normally guards
  // discarding the local database.
  state.resyncPending = false;
  clearTimer(state, "restartTimer");

  if (!state.child) {
    announce(id);
    return Promise.resolve();
  }

  record(id, "[station] stopping client");
  const gone = new Promise((resolve) => state.exitWaiters.push(resolve));
  signalStop(state, id);
  announce(id);
  return gone;
}

/**
 * Restart the client of an instance, optionally forcing a resync.
 * @param {object} instance Instance record.
 * @param {{resync?: boolean}} [opts] Whether the restart performs a resync.
 * @returns {Promise<void>} Resolves once the client has been asked to restart.
 */
export function restart(instance, opts = {}) {
  const state = runnerFor(instance.id);
  if (opts.resync) state.resyncPending = true;

  if (!state.child) {
    start(instance, {});
    return Promise.resolve();
  }

  // Stop, then let the exit handler bring it back up: waiting for the process
  // to actually be gone avoids two clients briefly sharing one config
  // directory.
  state.wantRunning = true;
  state.intentionalRestart = true;
  record(instance.id, "[station] restarting client");
  const gone = new Promise((resolve) => state.exitWaiters.push(resolve));
  signalStop(state, instance.id);
  return gone;
}

/**
 * Keep the client of an instance stopped while something else needs its
 * config directory, the dry run of a folder listing.
 *
 * Stopping alone is not enough: a client in its restart backoff has a timer
 * armed, and a Start, a restart after saving the selection or the resync
 * recovery can all bring it back while the directory is in use. While held,
 * none of them starts a process; what the account should do afterwards is kept
 * in wantRunning, and release() acts on it. A Stop during the hold therefore
 * still means stopped.
 * @param {string} id Instance id.
 * @returns {Promise<void>} Resolves once no client process of the instance is running.
 */
export function hold(id) {
  const state = runnerFor(id);
  state.held = true;
  clearTimer(state, "restartTimer");
  if (!state.child) {
    announce(id);
    return Promise.resolve();
  }
  // Not a crash: without this the exit would count as a failed start and push
  // the account into a backoff.
  state.intentionalRestart = true;
  record(id, "[station] pausing the client while the folder list is read");
  const gone = new Promise((resolve) => state.exitWaiters.push(resolve));
  signalStop(state, id);
  return gone;
}

/**
 * End a hold and start the client again if the account is meant to run.
 * @param {string} id Instance id.
 * @param {{instance?: object|null, resync?: boolean}} [opts] The current instance
 *   record, absent when it was deleted meanwhile, and whether the start needs
 *   --resync.
 * @returns {void}
 */
export function release(id, opts = {}) {
  const state = runnerFor(id);
  state.held = false;
  if (!opts.instance || !state.wantRunning || state.child) {
    announce(id);
    return;
  }
  if (opts.resync) state.resyncPending = true;
  clearTimer(state, "restartTimer");
  spawnClient(opts.instance);
}

/**
 * Current runtime state of an instance.
 * @param {string} id Instance id.
 * @returns {{running: boolean, wantRunning: boolean, pid: number|null, startedAt: number, failures: number, lastExit: object|null, resyncPending: boolean, signInRequired: boolean}} State snapshot.
 */
export function status(id) {
  const state = runnerFor(id);
  return {
    running: Boolean(state.child),
    wantRunning: state.wantRunning,
    pid: state.child?.pid ?? null,
    startedAt: state.child ? state.startedAt : 0,
    failures: state.failures,
    lastExit: state.lastExit,
    resyncPending: state.resyncPending,
    signInRequired: state.signInRequired,
    localSkips: [...state.localSkips],
  };
}

/**
 * Recent client output of an instance.
 * @param {string} id Instance id.
 * @returns {Array<{ts: string, line: string}>} Buffered log lines.
 */
export function logs(id) {
  return runnerFor(id).buffer.list();
}

/**
 * Forget everything the supervisor holds for an instance. Called after the
 * instance was deleted so its log buffer does not leak.
 * @param {string} id Instance id.
 * @returns {void}
 */
export function forget(id) {
  const state = runners.get(id);
  if (!state) return;
  clearTimer(state, "restartTimer");
  clearTimer(state, "killTimer");
  releaseExitWaiters(state);
  state.buffer.clear();
  closeLogFile(id);
  runners.delete(id);
}

/**
 * Stop every client. Used on container shutdown so clients get their SIGINT and
 * close their databases instead of being killed with the container.
 *
 * Every known runner is stopped, not only those with a live process: an
 * instance waiting out its restart backoff has no child but an armed timer, and
 * skipping it would let that timer spawn a fresh client in the middle of the
 * shutdown.
 *
 * @returns {Promise<void>} Resolves once all clients are gone or the grace period passed.
 */
export function stopAll() {
  const pending = [];
  for (const id of runners.keys()) {
    pending.push(
      Promise.race([
        stop(id),
        new Promise((resolve) => {
          const timer = setTimeout(resolve, STOP_GRACE_MS + 1000);
          // Do not let the safety net keep the process alive on its own.
          timer.unref?.();
        }),
      ])
    );
  }
  return Promise.all(pending).then(() => undefined);
}
