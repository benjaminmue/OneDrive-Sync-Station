#!/usr/bin/env node
// Stand-in for the OneDrive client, used by the integration tests.
//
// It implements just enough of the real command line surface to exercise the
// station end to end without a Microsoft account or a container: the file based
// sign-in handshake, monitor mode, and the read-only query commands. Behaviour
// can be steered through environment variables so tests can force failures.
//
//   FAKE_AUTH_FAIL=1     the sign-in exits non-zero instead of succeeding
//   FAKE_NO_AUTH_URL=1   no authorisation URL file is ever written
//   FAKE_MONITOR_EXIT=n  monitor mode exits with code n after a moment
//   FAKE_DRY_RUN_HOLD_MS=n  a dry run stays alive n ms after printing its folders
//   FAKE_RESYNC_EXIT=n   exit code for a resync demand (78 default, 126 = v2.5.11)
//   FAKE_SIGNIN_PROMPT=1 monitor mode finds an empty token and waits for a device code
//   FAKE_PROMPT_NAMED_FILE=1 monitor mode mentions files named after that prompt
//
// A refresh token reading "rejected-by-microsoft" stands for a token that is
// not empty but refused by Microsoft: every command that needs the account
// fails as the real client does, unless --reauth removed the token first.

import { writeFileSync, existsSync, readFileSync, mkdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

const argv = process.argv.slice(2);

/**
 * Read the value of a flag from the argument list.
 * @param {string} flag Flag name including dashes.
 * @returns {string|null} The value, or null when the flag is absent.
 */
function valueOf(flag) {
  const index = argv.indexOf(flag);
  return index === -1 ? null : argv[index + 1] ?? null;
}

const has = (flag) => argv.includes(flag);
const confDir = valueOf("--confdir");
const syncDir = valueOf("--syncdir");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Exit code for "a resync is required": 78 from client v2.5.12, which is the
// version the image ships, 126 up to v2.5.11. FAKE_RESYNC_EXIT=126 emulates the
// older client, as after a rollback.
const RESYNC_EXIT = Number(process.env.FAKE_RESYNC_EXIT || 78);

if (has("--version")) {
  process.stdout.write("onedrive v2.5.12-fake\n");
  process.exit(0);
}

// --reauth: the real client deletes the saved token before anything else and
// then signs in as if there had never been one.
if (has("--reauth") && confDir) rmSync(join(confDir, "refresh_token"), { force: true });

// Worded as the real client's handleClientUnauthorised() after an HTTP 400 on
// the token endpoint, followed by its forceExit().
const tokenFile = confDir ? join(confDir, "refresh_token") : null;
if (
  tokenFile &&
  existsSync(tokenFile) &&
  readFileSync(tokenFile, "utf8").trim() === "rejected-by-microsoft" &&
  !has("--display-config") &&
  !has("--logout")
) {
  console.log("");
  console.log("AADSTS70000: The provided value for the 'refresh_token' is not valid.");
  console.log("");
  console.log("ERROR: You will need to issue a --reauth and re-authorise this client to obtain a fresh auth token.");
  console.log("");
  process.exit(1);
}

// The file based sign-in: write the authorisation URL, wait for the response
// file, then report success. Mirrors `--auth-files authUrl:responseUrl`.
if (has("--auth-files")) {
  const spec = valueOf("--auth-files") || "";
  // The two paths are separated by a colon. On Windows each path may start with
  // a drive letter that carries a colon of its own, so the separator is the one
  // that is not part of such a prefix. The real client only ever runs on Linux,
  // where the simple case applies; this keeps the stub usable on both.
  const match = spec.match(/^((?:[A-Za-z]:)?[^:]*):((?:[A-Za-z]:)?.*)$/);
  const [urlFile, responseFile] = match ? [match[1], match[2]] : spec.split(":");

  if (process.env.FAKE_NO_AUTH_URL === "1") {
    process.stdout.write("simulated failure: no authorisation url\n");
    await sleep(2000);
    process.exit(1);
  }

  // Mirrors the shape of the real client's authorisation URL, including scope
  // and redirect_uri. It cannot complete a sign-in (the client id is not a real
  // application), but keeping the structure means anyone driving the stub sees
  // the same URL the station will hand out in production, rather than a
  // truncated one that fails with a confusing "missing parameter" error.
  const scope = encodeURIComponent(
    "Files.ReadWrite Files.ReadWrite.All Sites.ReadWrite.All offline_access"
  );
  const redirect = encodeURIComponent("https://login.microsoftonline.com/common/oauth2/nativeclient");
  writeFileSync(
    urlFile,
    "https://login.microsoftonline.com/common/oauth2/v2.0/authorize" +
      "?client_id=00000000-0000-0000-0000-00000000fake" +
      `&scope=${scope}&response_type=code&prompt=login&redirect_uri=${redirect}\n`
  );
  process.stdout.write("Waiting for authorisation response\n");

  for (let waited = 0; waited < 60_000; waited += 100) {
    if (existsSync(responseFile) && readFileSync(responseFile, "utf8").trim()) {
      if (process.env.FAKE_AUTH_FAIL === "1") {
        process.stdout.write("Authorisation failed\n");
        process.exit(1);
      }
      // The real client stores its refresh token in the config directory; the
      // station uses the presence of that file as proof of a completed sign-in.
      mkdirSync(confDir, { recursive: true });
      writeFileSync(join(confDir, "refresh_token"), "fake-refresh-token\n");
      process.stdout.write("Authorised. Quota: 1024 MB remaining\n");
      process.exit(0);
    }
    await sleep(100);
  }
  process.exit(1);
}

// Device code flow: the real client prints the verification URL and a code,
// then polls Microsoft by itself until the user confirms. The marker file plays
// the part of the user confirming.
if (process.env.FAKE_DEVICE_AUTH === "1" && has("--display-quota") && !has("--auth-files")) {
  const confirmFile = join(confDir || ".", ".device-confirmed");
  // Wording and endpoint copied from the real client. It matters which one:
  // Microsoft runs separate device endpoints for personal and work accounts,
  // and a code issued for one is rejected by the other as "expired".
  process.stdout.write("Please authorise this application by visiting the following URL:\n");
  process.stdout.write("https://login.microsoft.com/device\n");
  process.stdout.write("Enter the following code when prompted: FAKE-CODE-123\n");
  process.stdout.write("This code expires at: 2026-Aug-26 20:49:38\n");

  if (process.env.FAKE_DEVICE_REFUSED === "1") {
    process.stdout.write("ERROR: this tenant does not allow the device code flow\n");
    process.exit(1);
  }

  for (let waited = 0; waited < 30_000; waited += 100) {
    if (existsSync(confirmFile)) {
      mkdirSync(confDir, { recursive: true });
      writeFileSync(join(confDir, "refresh_token"), "fake-refresh-token\n");
      process.stdout.write("Authorised. Quota: 1024 MB remaining\n");
      process.exit(0);
    }
    await sleep(100);
  }
  process.stdout.write("The device code expired\n");
  process.exit(1);
}

if (has("--logout")) {
  process.stdout.write("Signed out\n");
  process.exit(0);
}

if (has("--display-config")) {
  const file = join(confDir || ".", "config");
  process.stdout.write(existsSync(file) ? readFileSync(file, "utf8") : "no config\n");
  process.stdout.write(`sync_dir = "${syncDir}"\n`);
  process.exit(0);
}

// Worded as v2.5.12 reports a clean scope. The command always exits 0, whatever
// the overall status; the station shows the text as it is.
if (has("--display-sync-status")) {
  process.stdout.write(
    "Synchronization status for the configured sync scope:\n\n" +
      "Microsoft OneDrive -> Local filesystem\n  No pending remote changes detected.\n\n" +
      "Local filesystem -> Microsoft OneDrive\n  No pending local changes detected.\n\n" +
      "Overall status: IN SYNC\n"
  );
  process.exit(0);
}

if (has("--display-quota")) {
  process.stdout.write("Total: 1024 MB\nUsed: 128 MB\nRemaining: 896 MB\n");
  process.exit(0);
}

// The real client checks for an outstanding resync before it runs anything at
// all, a read-only lookup included, and refuses with RESYNC_EXIT until one is
// granted. It also rejects --resync in combination with this lookup, so the
// only way out is a directory it finds nothing to complain about. A marker file
// lets a test put an account into that state.
if (has("--get-sharepoint-drive-id") && has("--resync")) {
  console.log("ERROR: --get-sharepoint-drive-id cannot be used with --resync or --resync-auth");
  process.exit(1);
}

// FAKE_LOOKUP_ALWAYS_REFUSED makes even a pristine directory demand a resync,
// which is what the real client was observed doing and what the station has to
// report rather than crash on.
if (
  has("--get-sharepoint-drive-id") &&
  confDir &&
  (existsSync(join(confDir, ".needs-resync")) || process.env.FAKE_LOOKUP_ALWAYS_REFUSED)
) {
  console.log("Reading configuration file: " + join(confDir, "config"));
  console.log("Configuration file successfully loaded");
  console.log("");
  console.log(
    "An application configuration change has been detected where a --resync is required"
  );
  process.exit(RESYNC_EXIT);
}

if (has("--get-sharepoint-drive-id")) {
  const site = valueOf("--get-sharepoint-drive-id");
  // Microsoft hands out a new refresh token whenever one is redeemed, and the
  // client stores it where it is running. Tagging the value with the directory
  // is what lets a test tell a copied-back token from an untouched one.
  if (confDir && existsSync(join(confDir, "refresh_token"))) {
    // FAKE_ROTATE_SOURCE simulates the account's own monitor rotating its token
    // while this lookup is running, which is the window the station has to
    // survive: writing back afterwards would hand the account a spent token.
    if (process.env.FAKE_ROTATE_SOURCE) {
      writeFileSync(process.env.FAKE_ROTATE_SOURCE, "token-B-rotated-by-monitor");
    }
    writeFileSync(join(confDir, "refresh_token"), "rotated-in-" + basename(confDir));
  }
  process.stdout.write(
    `Library Name = ${site} Documents\ndrive_id = b!FAKEDRIVEID123\n\n` +
      `Library Name = ${site} Archive\ndrive_id = b!FAKEDRIVEID456\n`
  );
  process.exit(0);
}

if (has("--sync") && has("--dry-run")) {
  // The real client names every directory it would create, and that output is
  // the only place the folder listing comes from: its dry-run database is not
  // left behind. Mirroring the wording is what makes the discovery path
  // testable at all.
  process.stdout.write("DRY-RUN Configured. Output below shows what would have occurred.\n");
  for (const dir of ["./Scans", "./Bilder", "./Bilder/Paps"]) {
    process.stdout.write(`Attempting to create local directory: ${dir}\n`);
    process.stdout.write(`DRY-RUN: Not creating local directory: ${dir}\n`);
  }
  process.stdout.write("DRY-RUN: would download 3 files\n");
  await new Promise((resolve) => setTimeout(resolve, Number(process.env.FAKE_DRY_RUN_HOLD_MS || 0)));
  process.exit(0);
}

// Monitor mode: emit a line now and then until we are asked to stop, so the
// station has something to tail and a process to supervise.
if (has("--monitor")) {
  const exitAfter = Number(process.env.FAKE_MONITOR_EXIT || 0);

  // The real client refuses to run and exits with EXIT_RESYNC_REQUIRED (78 from
  // v2.5.12, 126 up to v2.5.11, chosen through FAKE_RESYNC_EXIT) when its
  // configuration changed since the last run, which includes the very
  // first run after a sign-in. A marker file reproduces that: the demand is
  // raised once and satisfied by a start that carries --resync.
  // FAKE_DEMAND_RESYNC=always keeps demanding it even when the start carries
  // --resync, which is the case that used to wedge an account: the station had
  // spent its one grant and every later restart omitted the flag.
  const resyncMarker = join(confDir || ".", ".resync-demanded");
  if (process.env.FAKE_DEMAND_RESYNC === "always") {
    console.log("An application configuration change has been detected");
    process.exit(RESYNC_EXIT);
  }
  if (process.env.FAKE_DEMAND_RESYNC === "1" && !has("--resync") && !existsSync(resyncMarker)) {
    writeFileSync(resyncMarker, "demanded\n");
    process.stdout.write("An application configuration change has been detected\n");
    process.exit(RESYNC_EXIT);
  }

  // An empty refresh token, as seen on real accounts: the client asks for a
  // device code sign-in and waits for it, printing a line every few seconds.
  if (process.env.FAKE_SIGNIN_PROMPT === "1") {
    process.stdout.write(`RefreshToken file exists but is empty: ${join(confDir || ".", "refresh_token")}\n`);
    process.stdout.write("Please authorise this application by visiting the following URL:\n");
    process.stdout.write("https://login.microsoft.com/device\n");
    process.stdout.write("Enter the following code when prompted: FAKE-CODE-456\n");
    process.on("SIGINT", () => process.exit(130));
    setInterval(() => process.stdout.write("[14m 59s remaining] Still pending authorisation ...\n"), 200);
    await new Promise(() => {});
  }

  process.stdout.write(`Starting monitor mode for ${syncDir}\n`);
  // A file named after the client's own sign-in prompt, as ordinary output.
  if (process.env.FAKE_PROMPT_NAMED_FILE === "1") {
    process.stdout.write("Downloading file: Notes/Still pending authorisation ....txt ... done\n");
    process.stdout.write("Skipping file - excluded by skip_file config: ./[14m 59s remaining] Still pending authorisation ...\n");
  }
  if (has("--resync")) process.stdout.write("Performing a database resync\n");

  // Both directions of an active selection, worded as the real client words
  // them. Only the local one means data on this server is unprotected; the
  // remote one is the selection doing its job.
  if (process.env.FAKE_LOCAL_SKIP === "1") {
    process.stdout.write("Skipping path - excluded by sync_list config: Remote/Ignored\n");
    process.stdout.write(
      `Skipping file - excluded by sync_list config: ${syncDir}/Notizen/geheim.txt\n`
    );
  }

  let stopping = false;
  const finish = () => {
    if (stopping) return;
    stopping = true;
    process.stdout.write("Shutting down\n");
    process.exit(0);
  };
  process.on("SIGINT", finish);
  process.on("SIGTERM", finish);

  if (exitAfter) {
    setTimeout(() => process.exit(exitAfter), 300);
  }
  setInterval(() => process.stdout.write("Syncing changes\n"), 500);
  // Keep the event loop alive until a signal arrives.
  await new Promise(() => {});
}

process.stdout.write(`unhandled arguments: ${argv.join(" ")}\n`);
process.exit(2);
