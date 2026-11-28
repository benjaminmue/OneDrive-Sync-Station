// HTTP layer: every route of the station.
//
// Kept separate from server.js so tests can build the app and drive it through
// fastify's inject() without opening a port or starting any sync client.
//
// Route conventions:
//   - every /api route except the four public ones requires a session
//   - the `:id` parameter is resolved through instances.requireInstance(), which
//     validates the slug before it is ever used as a directory name
//   - validation failures surface as 400 with the offending field, so the UI can
//     point at the control that needs fixing

import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import fastifyCookie from "@fastify/cookie";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";

import { DATA_DIR, loadSettings, saveSettings } from "./config.js";
import {
  hashPassword,
  verifyPassword,
  getCookieSecret,
  createSession,
  destroySession,
  destroyAllSessions,
  isAuthed,
} from "./auth.js";
import * as instances from "./instances.js";
import * as supervisor from "./supervisor.js";
import * as onedrive from "./onedrive.js";
import * as authflow from "./authflow.js";
import * as synclist from "./synclist.js";
import * as foldertree from "./foldertree.js";
import * as permissions from "./permissions.js";
import * as discovery from "./discovery.js";
import { readMonitorStatus } from "./monitorstatus.js";
import * as ratelimit from "./ratelimit.js";
import * as validate from "./validate.js";
import { ValidationError } from "./validate.js";
import { AuthFlowError } from "./authflow.js";
import { log } from "./logger.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8"));

/** Routes reachable without a session. Everything else is gated. */
const PUBLIC_ROUTES = new Set(["/api/health", "/api/state", "/api/setup-password", "/api/login"]);

/** Methods that never change state, so they need no origin check. */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** How much unsent event data a browser may accumulate before it is cut loose. */
const SSE_BACKPRESSURE_LIMIT_BYTES = 1024 * 1024;

/**
 * Throttle state of the client for the routes that verify the web UI password.
 * Sign-in and password change share one bucket per address, so failures on one
 * route count against the other and switching routes buys no extra attempts.
 * @param {import("fastify").FastifyRequest} request Incoming request.
 * @returns {{client: string, retryAfter: number}} Throttle key; retryAfter is
 *   the lockout in seconds, 0 when the attempt may proceed.
 */
function passwordThrottle(request) {
  const client = request.ip || "unknown";
  const gate = ratelimit.check(client);
  return { client, retryAfter: gate.allowed ? 0 : gate.retryAfterSeconds };
}

/**
 * Answer a locked-out password attempt.
 * @param {import("fastify").FastifyReply} reply Reply to send.
 * @param {number} retryAfter Seconds until the next attempt is allowed.
 * @returns {import("fastify").FastifyReply} The sent reply.
 */
function sendLockedOut(reply, retryAfter) {
  reply.header("Retry-After", String(retryAfter));
  return reply.code(429).send({ error: "too-many-attempts", retryAfter });
}

/**
 * Build the Fastify application with all routes registered.
 * @returns {Promise<import("fastify").FastifyInstance>} The ready application.
 */
export async function createApp() {
  // trustProxy is opt-in through TRUSTED_PROXIES, not on by default. With it on,
  // request.ip comes from X-Forwarded-For, which any client can set: since that
  // is the login throttle's key, a new header value bought a fresh bucket on
  // every attempt and the throttle was decorative. Behind a real proxy, set the
  // variable to that proxy's address (or a CIDR) so the header is trusted from
  // there and nowhere else.
  const trustProxy = process.env.TRUSTED_PROXIES
    ? process.env.TRUSTED_PROXIES.split(",").map((entry) => entry.trim()).filter(Boolean)
    : false;
  const app = Fastify({ logger: false, trustProxy });

  // Tolerate body-less POSTs that still send `Content-Type: application/json`
  // (fetch does this): an empty body parses to {} instead of a 400.
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
    if (!body || !body.trim()) return done(null, {});
    try {
      done(null, JSON.parse(body));
    } catch (err) {
      err.statusCode = 400;
      done(err);
    }
  });

  await app.register(fastifyCookie, { secret: getCookieSecret() });
  await app.register(fastifyStatic, { root: join(__dirname, "..", "public"), prefix: "/" });

  // Validation failures are user input problems, not server faults: report them
  // as 400 with the offending field. Anything else is logged and reduced to a
  // generic message so internals never reach the browser.
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ValidationError) {
      return reply.code(400).send({ error: error.reason, field: error.field });
    }
    if (error instanceof AuthFlowError) {
      log.warn("sign-in handshake failed", { url: request.url });
      return reply.code(error.statusCode).send({ error: "signin-failed", detail: error.message });
    }
    if (error.statusCode && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: error.message });
    }
    log.error("request failed", { url: request.url, err: error.message });
    return reply.code(500).send({ error: "internal-error" });
  });

  // The decision is made on the route the router actually matched, never on the
  // raw URL. The router decodes the path and the raw URL is not decoded, so a
  // check on request.url let `/%61pi/instances` reach /api/instances without a
  // session. Anything that did not match an API route is the static web UI.
  app.addHook("preHandler", async (request, reply) => {
    const route = request.routeOptions.url;
    if (!route?.startsWith("/api/") || PUBLIC_ROUTES.has(route)) return;
    if (!isAuthed(request, reply)) return reply.code(401).send({ error: "unauthorized" });
  });

  // Requests that change something must come from the web UI itself. The
  // session cookie is SameSite=Lax, which stops other sites but not another
  // service on the same host under a different port: that counts as the same
  // site, and a plain text/plain POST from it would carry the cookie. Browsers
  // say where a request comes from in Sec-Fetch-Site, but only over HTTPS or
  // to localhost; on plain HTTP in a LAN they still send Origin with every
  // write. Neither header means no browser is involved (curl, scripts), and
  // there is no ambient cookie to abuse. The Origin is compared with
  // request.host, which follows X-Forwarded-Host only from TRUSTED_PROXIES, so
  // a proxy that rewrites Host keeps working and nobody else can fake it.
  app.addHook("onRequest", async (request, reply) => {
    if (SAFE_METHODS.has(request.method)) return;
    const site = request.headers["sec-fetch-site"];
    if (site !== undefined) {
      if (site === "same-origin" || site === "none") return;
      return reply.code(403).send({ error: "cross-origin-request" });
    }
    const origin = request.headers.origin;
    if (origin === undefined) return;
    let originHost;
    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = null;
    }
    if (originHost !== request.host) {
      return reply.code(403).send({ error: "cross-origin-request" });
    }
  });

  /**
   * Resolve the `:id` route parameter to an instance record.
   * @param {import("fastify").FastifyRequest} request Incoming request.
   * @returns {object} The instance record.
   * @throws {ValidationError} When the id is invalid or unknown.
   */
  const instanceFromRequest = (request) => instances.requireInstance(request.params.id);

  // --- Public ---------------------------------------------------------------

  app.get("/api/health", async () => ({ status: "ok", version: pkg.version }));

  app.get("/api/state", async (request, reply) => {
    const settings = loadSettings();
    const authed = isAuthed(request, reply);
    const client = await onedrive.version();
    // The host path and the account count are only interesting to someone who
    // is signed in, and they tell a network scanner more about this machine
    // than it needs to know.
    return {
      version: pkg.version,
      // The package version stays put across rebuilds, so it cannot answer the
      // question an operator has right after an update: is this the new image?
      build: process.env.BUILD_REF ? process.env.BUILD_REF.slice(0, 7) : null,
      clientVersion: client.ok ? client.text.split("\n")[0] : null,
      setupNeeded: !settings.guiPasswordHash,
      authed,
      dataDir: authed ? DATA_DIR : undefined,
      instanceCount: authed ? instances.listInstances().length : undefined,
    };
  });

  app.post("/api/setup-password", async (request, reply) => {
    if (loadSettings().guiPasswordHash) {
      return reply.code(409).send({ error: "already-configured" });
    }
    const password = validate.password(request.body?.password);
    // Deliberately no await between the check above and the write below: the
    // hashing is synchronous, so nothing can interleave and hand a second
    // first-time request its own session. The second check costs nothing and
    // keeps that true if the hashing ever becomes asynchronous.
    const hash = hashPassword(password);
    if (loadSettings().guiPasswordHash) {
      return reply.code(409).send({ error: "already-configured" });
    }
    saveSettings({ guiPasswordHash: hash });
    createSession(request, reply);
    log.info("web ui password set");
    return { ok: true };
  });

  app.post("/api/login", async (request, reply) => {
    // Throttled per client: this route is reachable without a session and does
    // deliberately expensive work, so it is both the place to guess passwords
    // and the cheapest way to keep the station busy.
    const { client, retryAfter } = passwordThrottle(request);
    if (retryAfter) return sendLockedOut(reply, retryAfter);

    const settings = loadSettings();
    if (!(await verifyPassword(request.body?.password, settings.guiPasswordHash))) {
      ratelimit.recordFailure(client);
      return reply.code(401).send({ error: "invalid-password" });
    }
    ratelimit.recordSuccess(client);
    createSession(request, reply);
    return { ok: true };
  });

  // --- Session --------------------------------------------------------------

  app.post("/api/logout", async (request, reply) => {
    destroySession(request, reply);
    return { ok: true };
  });

  app.post("/api/change-password", async (request, reply) => {
    // Same throttle and bucket as the sign-in: this route checks the current
    // password with the same expensive hash, so without it a stolen session
    // became an unlimited password oracle and a way to keep the station busy.
    const { client, retryAfter } = passwordThrottle(request);
    if (retryAfter) return sendLockedOut(reply, retryAfter);

    const settings = loadSettings();
    if (!(await verifyPassword(request.body?.currentPassword, settings.guiPasswordHash))) {
      ratelimit.recordFailure(client);
      return reply.code(401).send({ error: "invalid-password" });
    }
    ratelimit.recordSuccess(client);
    const next = validate.password(request.body?.newPassword);
    saveSettings({ guiPasswordHash: hashPassword(next) });
    // Every other session was created with the old password; drop them all and
    // keep only the one that just proved knowledge of the new one.
    destroyAllSessions();
    createSession(request, reply);
    return { ok: true };
  });

  // --- Instances ------------------------------------------------------------

  /**
   * Supervisor state of an instance plus the client's own status file, which is
   * only passed on when it belongs to the process running right now.
   * @param {string} id Instance id.
   * @returns {{runtime: object, monitor: object|null}} Both, for the instance record.
   */
  const runtimeOf = (id) => {
    const runtime = supervisor.status(id);
    return { runtime, monitor: readMonitorStatus(id, runtime) };
  };

  app.get("/api/instances", async () =>
    instances.listInstances().map((instance) => ({
      ...instances.describeInstance(instance),
      ...runtimeOf(instance.id),
      discovering: discovery.isRunning(instance.id),
      // The card shows a waiting state for it, so the list has to carry it too.
      signInPending: authflow.isPending(instance.id),
      // Lets the card offer the next step rather than repeating the previous one.
      foldersKnown: foldertree.readFolderTree(instance).available,
    }))
  );

  app.post("/api/instances", async (request) => {
    const instance = instances.createInstance(request.body || {});
    log.info("instance created", { instance: instance.id, type: instance.type });
    return instances.describeInstance(instance);
  });

  app.get("/api/instances/:id", async (request) => {
    const instance = instanceFromRequest(request);
    return {
      ...instances.describeInstance(instance),
      ...runtimeOf(instance.id),
      signInPending: authflow.isPending(instance.id),
      discovering: discovery.isRunning(instance.id),
    };
  });

  app.patch("/api/instances/:id", async (request) => {
    const instance = instanceFromRequest(request);
    const updated = instances.updateInstance(instance.id, request.body || {});
    // Option changes only reach a running client on restart, so a running
    // instance is cycled to keep the UI and the running client in agreement.
    if (supervisor.status(updated.id).running) await supervisor.restart(updated);
    return instances.describeInstance(updated);
  });

  app.delete("/api/instances/:id", async (request) => {
    const instance = instanceFromRequest(request);
    await authflow.cancel(instance.id);
    await supervisor.stop(instance.id);
    supervisor.forget(instance.id);
    instances.deleteInstance(instance.id, {
      deleteData: validate.boolean(request.query?.deleteData),
    });
    log.info("instance deleted", { instance: instance.id });
    return { ok: true };
  });

  // --- Sign-in --------------------------------------------------------------

  app.post("/api/instances/:id/signin/begin", async (request, reply) => {
    const instance = instanceFromRequest(request);
    // A running monitor holds the same config directory; letting a second client
    // authorise into it at the same time would race over the token files.
    await supervisor.stop(instance.id);

    // The flow is a stored option rather than a request parameter, because the
    // client reads it from its config file: the two have to agree, and the
    // config is written when the option changes.
    // An attempt that is already waiting is handed back as it is. Starting a
    // second one would invalidate the device code the user is typing, or the
    // authorisation page they have open, and both failures look to them like
    // the station is broken rather than like a second request.
    const existing = authflow.attemptState(instance);
    if (existing.pending) {
      return existing.mode === "device"
        ? { mode: "device", resumed: true, ...existing.devicePrompt }
        : { mode: "redirect", resumed: true, authUrl: existing.authUrl };
    }

    // Microsoft blocks the device code grant for personal accounts unless it
    // has approved the application, and reports the refusal as an expired code
    // even seconds after issuing it. Accepting the request would hand the user
    // a code that cannot work, so it is refused here as well as hidden in the
    // UI: the API must not depend on the UI to enforce this.
    const wantDevice = validate.boolean(request.body?.useDeviceAuth);
    if (wantDevice && instance.type === "personal") {
      return reply.code(409).send({ error: "device-auth-unavailable-for-personal" });
    }
    if (wantDevice !== Boolean(instance.options.useDeviceAuth)) {
      instances.updateInstance(instance.id, { options: { useDeviceAuth: wantDevice } });
    }
    const updated = instances.requireInstance(instance.id);

    if (wantDevice) {
      const prompt = await authflow.beginDeviceAuth(updated);
      return { mode: "device", ...prompt };
    }
    const started = await authflow.begin(updated);
    return { mode: "redirect", ...started };
  });

  // Polled by the UI while the user is entering the code at Microsoft. The
  // client does the waiting itself in this flow, so there is nothing to send
  // back to it, only its outcome to report.
  app.post("/api/instances/:id/signin/poll", async (request) => {
    const instance = instanceFromRequest(request);
    const result = await authflow.pollDeviceAuth(instance);
    if (!result.done) return { done: false, authenticated: false };
    const authenticated = instances.isAuthenticated(instance);
    if (authenticated) discovery.start(instance);
    return { ...result, authenticated };
  });

  app.get("/api/instances/:id/signin/state", async (request) =>
    authflow.attemptState(instanceFromRequest(request))
  );

  app.post("/api/instances/:id/signin/complete", async (request) => {
    const instance = instanceFromRequest(request);
    const result = await authflow.complete(instance, request.body?.responseUrl);
    const authenticated = instances.isAuthenticated(instance);
    // Not a sync: a discovery run, which downloads nothing and produces the
    // folder list. Asking the user to choose before anything is known about the
    // account is a decision without information, so the station goes and gets
    // the information first.
    if (authenticated) discovery.start(instance);
    return { ...result, authenticated };
  });

  app.post("/api/instances/:id/signin/cancel", async (request) => {
    const instance = instanceFromRequest(request);
    await authflow.cancel(instance.id);
    return { ok: true };
  });

  app.post("/api/instances/:id/signout", async (request) => {
    const instance = instanceFromRequest(request);
    await supervisor.stop(instance.id);
    const result = await onedrive.logout(instance);
    return { ...result, authenticated: instances.isAuthenticated(instance) };
  });

  // --- Sync control ---------------------------------------------------------

  app.post("/api/instances/:id/start", async (request, reply) => {
    const instance = instanceFromRequest(request);
    if (!instances.isAuthenticated(instance)) {
      return reply.code(409).send({ error: "not-authenticated" });
    }
    // The dry-run fallback of a folder listing holds the config directory, and
    // it has the selection moved aside: a client started now would see no
    // selection, which means the whole account.
    if (discovery.holdsClient(instance.id)) {
      return reply.code(409).send({ error: "discovery-running" });
    }
    // An empty selection means "everything" to the client, and on a large
    // account that is gigabytes nobody asked for. The station promises that
    // nothing downloads unbidden, so starting without a selection has to be
    // said out loud rather than inferred from a press of Start.
    const selection = synclist.read(instance);
    if (!selection.exists && !request.body?.acceptFullSync) {
      return reply.code(409).send({ error: "selection-empty" });
    }

    // Starting is the moment the user accepts what will be synced, whether they
    // picked folders or knowingly chose to take everything.
    if (!instance.setupComplete) instances.updateInstance(instance.id, { setupComplete: true });
    supervisor.start(instance);
    return supervisor.status(instance.id);
  });

  app.post("/api/instances/:id/stop", async (request) => {
    const instance = instanceFromRequest(request);
    await supervisor.stop(instance.id);
    return supervisor.status(instance.id);
  });

  app.post("/api/instances/:id/restart", async (request, reply) => {
    const instance = instanceFromRequest(request);
    if (!instances.isAuthenticated(instance)) {
      return reply.code(409).send({ error: "not-authenticated" });
    }
    // The dry-run fallback of a folder listing holds the config directory, and
    // it has the selection moved aside: a client started now would see no
    // selection, which means the whole account.
    if (discovery.holdsClient(instance.id)) {
      return reply.code(409).send({ error: "discovery-running" });
    }
    await supervisor.restart(instance, { resync: validate.boolean(request.body?.resync) });
    return supervisor.status(instance.id);
  });

  app.get("/api/instances/:id/logs", async (request) => {
    const instance = instanceFromRequest(request);
    return { lines: supervisor.logs(instance.id) };
  });

  // --- Diagnostics ----------------------------------------------------------

  app.get("/api/instances/:id/status", async (request) =>
    onedrive.displaySyncStatus(instanceFromRequest(request))
  );

  app.get("/api/instances/:id/quota", async (request) =>
    onedrive.displayQuota(instanceFromRequest(request))
  );

  app.get("/api/instances/:id/config", async (request) =>
    onedrive.displayConfig(instanceFromRequest(request))
  );

  app.get("/api/instances/:id/admin-consent-url", async (request) =>
    onedrive.displayAdminConsentUrl(instanceFromRequest(request))
  );

  app.post("/api/instances/:id/dry-run", async (request) =>
    onedrive.dryRun(instanceFromRequest(request))
  );

  // Not a diagnostic, it changes files: a POST, and the walk holds a per-account
  // lock so repeated clicks cannot pile up walks over a large share.
  app.post("/api/instances/:id/repair-permissions", async (request) =>
    permissions.repairDataModes(instanceFromRequest(request))
  );

  // --- sync_list ------------------------------------------------------------

  app.get("/api/instances/:id/synclist", async (request) =>
    synclist.read(instanceFromRequest(request))
  );

  // Reads what the last discovery run stored plus the client's item cache and
  // the data directory; no request to Microsoft happens here.
  app.get("/api/instances/:id/folders", async (request) => {
    const instance = instanceFromRequest(request);
    return {
      ...foldertree.readFolderTree(instance),
      discovering: discovery.isRunning(instance.id),
    };
  });

  // Looks at the account without downloading anything, so the folder list
  // exists before the first byte is transferred.
  app.post("/api/instances/:id/discover", async (request, reply) => {
    const instance = instanceFromRequest(request);
    if (!instances.isAuthenticated(instance)) {
      return reply.code(409).send({ error: "not-authenticated" });
    }

    // Graph leaves a running account alone. Only the dry-run fallback needs the
    // client stopped, and the run holds and resumes it on its own.
    const started = discovery.start(instance);
    return started;
  });

  app.post("/api/instances/:id/discover/stop", async (request) => {
    const instance = instanceFromRequest(request);
    discovery.stop(instance.id);
    return { ok: true };
  });

  app.put("/api/instances/:id/synclist", async (request) => {
    const instance = instanceFromRequest(request);
    const stored = synclist.write(instance, request.body?.text);
    // The client only picks up a changed selection after a full resync. Without
    // it the UI would show a rule set the running client is not applying.
    const running = supervisor.status(instance.id).running;
    if (running) await supervisor.restart(instance, { resync: true });
    return { ...stored, resyncTriggered: running };
  });

  // --- SharePoint lookup ----------------------------------------------------

  app.post("/api/sharepoint/lookup", async (request, reply) => {
    // The lookup runs as an account that can see the site, so it borrows an
    // instance that is already signed in. Business accounts are the usual source.
    const instance = instances.requireInstance(request.body?.instanceId);
    if (!instances.isAuthenticated(instance)) {
      return reply.code(409).send({ error: "not-authenticated" });
    }
    const site = validate.siteName(request.body?.site);
    const result = await onedrive.getSharePointDriveId(instance, site);

    // The lookup had to run in isolation and Microsoft rotated the refresh
    // token in the process. A running client is still holding the spent one, so
    // it is restarted to pick up what was written back.
    if (result.isolated && supervisor.status(instance.id).running) {
      await supervisor.restart(instance);
    }

    return result;
  });

  // --- Live updates ---------------------------------------------------------

  app.get("/api/events", async (request, reply) => {
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no", // keep reverse proxies from buffering the stream
    });

    let closed = false;
    /** Detach everything this connection holds. Safe to call more than once. */
    const teardown = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      supervisor.events.off("log", onLog);
      supervisor.events.off("state", onState);
      discovery.events.off("discovery", onDiscovery);
    };

    /**
     * Write to the stream, dropping the connection if the client cannot keep up.
     *
     * A monitor in verbose mode produces a steady stream of lines. If the
     * browser stalls, Node buffers the backlog in memory indefinitely, so a
     * single frozen tab could grow the container's memory until it is killed.
     * Closing the slow connection is the right answer: the UI reconnects and
     * refetches the buffered log.
     *
     * @param {string} chunk Raw text to write, already in SSE wire format.
     */
    const writeChunk = (chunk) => {
      if (closed) return;
      const flushed = reply.raw.write(chunk);
      if (!flushed && reply.raw.writableLength > SSE_BACKPRESSURE_LIMIT_BYTES) {
        teardown();
        reply.raw.destroy();
      }
    };

    /**
     * Send one named event.
     * @param {string} event Event name.
     * @param {object} payload JSON serialisable payload.
     */
    const send = (event, payload) => {
      writeChunk(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    const onLog = (payload) => send("log", payload);
    const onState = (payload) => send("state", payload);
    // A discovery run ending is what fills the folder list, so the browser has
    // to hear about it: otherwise the panel keeps showing "no list yet" until
    // someone thinks to press reload.
    const onDiscovery = (payload) => send("discovery", payload);
    supervisor.events.on("log", onLog);
    supervisor.events.on("state", onState);
    discovery.events.on("discovery", onDiscovery);

    // Proxies drop idle connections; a comment line keeps the stream warm
    // without showing up as an event in the browser.
    const heartbeat = setInterval(() => writeChunk(": ping\n\n"), 25_000);
    // Node holds the headers back until the first write, and the browser only
    // reports the stream as open once they arrive. Without this the UI shows
    // "reconnecting" until the first heartbeat.
    writeChunk(": connected\n\n");

    request.raw.on("close", teardown);
    // A write to an already dead socket emits an error event. Without a handler
    // that is an unhandled 'error' on a stream, which takes the process down.
    reply.raw.on("error", teardown);
  });

  return app;
}
