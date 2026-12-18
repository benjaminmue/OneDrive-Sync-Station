// OneDrive Sync Station web UI.
//
// Dependency free by design: the container ships this file as-is, so there is
// no build step, no framework and no external request. The UI is a set of
// small render functions over the JSON API plus a server-sent event stream.
//
// Security rule that everything below follows: any value that comes from the
// API (account names, paths, client output, log lines, error text) is inserted
// with textContent or element properties, never as HTML. innerHTML is not used
// at all.
//
// Rendering model: each account is a card with two regions. The summary region
// (name, status, action buttons) is cheap and rebuilt on every refresh. The
// panels region (sign-in flow, log tail, folder editor, tools) is stateful -
// it holds focus, drafts and scroll positions, and is therefore never touched
// by a refresh. That is what keeps a live state event from wiping a half-typed
// sign-in URL.

"use strict";

import { hideRoutine, routineLineFilter } from "./logfilter.js";

// --- Strings ----------------------------------------------------------------

/**
 * Every user-facing string, keyed by dotted id. This is the translation seam:
 * add a second table and switch `strings` to it, nothing else changes.
 * `{name}` style placeholders are filled by t().
 */
export const en = {
  "app.title": "OneDrive Sync Station",
  "app.skipToContent": "Skip to content",
  "app.metaClient": "client {version}",
  "app.metaBuild": "build {ref}",
  "app.unreachable": "Could not reach the station: {error}",
  "app.live": "live",
  "app.reconnecting": "reconnecting…",

  "common.cancel": "Cancel",
  "signin.abort": "Cancel sign-in",
  "signin.resumed":
    "A sign-in is already waiting for this account. Use the code below; asking " +
    "for a new one would make this one invalid.",
  "common.close": "Close",
  "common.working": "Working…",
  "common.copyFailed":
    "This browser will not let the page copy for you over a plain http " +
    "connection. Select the text and copy it yourself.",

  "setup.title": "Set a web UI password",
  "setup.hint":
    "This UI can sign in to Microsoft accounts and reaches every synced file, " +
    "so it is password protected. At least 8 characters.",
  "setup.password": "Password",
  "setup.repeat": "Repeat password",
  "setup.submit": "Save password",
  "setup.mismatch": "The two passwords do not match.",
  "setup.tooShort": "The password must be at least 8 characters long.",

  "login.title": "Sign in",
  "login.password": "Password",
  "login.submit": "Sign in",
  "login.wrongPassword": "Wrong password.",

  "accounts.title": "Accounts",
  "accounts.add": "Add account",
  "accounts.countOne": "1 account · data in {dir}",
  "accounts.countMany": "{n} accounts · data in {dir}",

  "empty.title": "No accounts yet",
  "empty.intro":
    "An account is one OneDrive Personal, one OneDrive Business or one SharePoint " +
    "document library. Each gets its own folder below the data volume and syncs " +
    "independently. Three steps:",
  "empty.step1Title": "Add the account.",
  "empty.step1Text": "A display name and the type are enough.",
  "empty.step2Title": "Sign in to Microsoft.",
  "empty.step2Text":
    "The station shows a Microsoft link. You sign in on Microsoft's own pages and " +
    "paste one URL back, your password never touches this UI.",
  "empty.step3Title": "Choose what to sync.",
  "empty.step3Text":
    "Nothing downloads on its own. The station reads the folder list first; " +
    "tick what you want and press Start, or take everything.",
  "empty.add": "Add your first account",

  "type.personal": "Personal",
  "type.business": "Business",
  "type.sharepoint": "SharePoint",
  "type.personalLong": "OneDrive Personal",
  "type.businessLong": "OneDrive Business",
  "type.sharepointLong": "SharePoint library",

  "status.notSignedIn": "Not signed in",
  "status.signInRequired": "Sign-in required",
  "status.running": "Running",
  "status.starting": "Starting…",
  "status.retrying": "Failing",
  "status.stopped": "Stopped",
  "status.discovering": "Reading folders",
  "status.signingIn": "Waiting for sign-in",
  "status.up": "up {duration}",
  "status.resyncQueued": "resync queued",
  "status.exitCode": "exit code {code}",
  "status.exitSignal": "signal {signal}",
  "monitor.starting": "Client is starting up",
  "monitor.syncing": "Syncing, cycle started {ago} ago",
  "monitor.syncingNow": "Syncing",
  "monitor.idle": "Idle, last successful sync {ago} ago",
  "monitor.idleNever": "Idle, no successful sync yet",
  "monitor.degraded": "Last cycle {ago} ago ended with: {result}",
  "monitor.failures": "Failed items in the last cycle: {download} download, {upload} upload",
  "monitor.unreachable": "Microsoft is not reachable",
  "account.failingAlert":
    "The sync client keeps exiting right after start ({n} attempts, last {exit}). " +
    "It is retried automatically with increasing delay, check the log.",
  "account.stoppedAfterExit": "Last run ended with {exit}. Check the log before starting again.",
  "account.signInRequiredAlert":
    "The sync client has no valid sign-in for this account and was stopped. Sign in again to resume syncing.",

  "action.start": "Start",
  "start.noSelectionConfirm":
    "Nothing is selected for {name}, and an empty selection means the whole "
    + "account. Everything in it will be downloaded to this server. Continue?",
  "action.stop": "Stop",
  "action.signIn": "Sign in",
  "action.logs": "Log",
  "action.folders": "Folders",
  "action.tools": "Tools",

  "signin.title": "Sign in to Microsoft",
  "signin.preparing": "Preparing the sign-in…",
  "signin.step1Title": "Open the Microsoft sign-in page.",
  "signin.step1Text":
    "Sign in with the account you want to sync and accept the requested permissions.",
  "signin.open": "Open Microsoft sign-in",
  "signin.copy": "Copy link",
  "signin.copied": "Link copied to the clipboard.",
  "signin.step2Title": "Microsoft will warn you on the next page. Read this first.",
  "signin.step2Text":
    "After the sign-in you land on a near-empty page that says the URL contains " +
    "your password and should not be shared. That warning exists because " +
    "attackers do ask people for exactly this address. It is not a password: it " +
    "is a one-time code that only this station can redeem, and it expires within " +
    "minutes. Pasting it below is the intended way. Give it to nobody else, and " +
    "never to someone who asked you for it.",
  "signin.step2Hurry":
    "Copy the address straight away. The page redirects itself after a few " +
    "seconds, and the code is gone from the address bar afterwards. If that " +
    "happens, close the tab and start the sign-in again.",
  "signin.method": "How do you want to sign in?",
  "signin.start": "Start sign-in",
  "signin.methodDevice": "Enter a code at Microsoft (recommended)",
  "signin.methodRedirect": "Copy an address back from the browser",
  "signin.methodDeviceHint":
    "You open one Microsoft page, type a short code, and this account signs " +
    "itself in. Nothing has to be copied back. Some company tenants forbid " +
    "this method; if it is refused, use the other one.",
  "signin.methodDeviceBlocked":
    "Not available for personal Microsoft accounts. Microsoft blocks this " +
    "method for outlook.com, hotmail.com and similar accounts unless it has " +
    "approved the application, and rejects the code as expired even when it is " +
    "seconds old. Use the other method below.",
  "signin.methodRedirectHint":
    "You sign in and then copy the address of the page you land on back into " +
    "this form. It works everywhere, but the page redirects itself after a few " +
    "seconds, so you have to be quick. Read the note below before you start.",
  "signin.warningTitle": "Read this before you start",
  "signin.warningIntro":
    "After signing in, Microsoft shows a nearly empty page with this text:",
  "signin.warningQuote":
    "This page is not normally shown and could be a sign of a phishing attempt. " +
    "The URL contains your password. Close this page immediately and do not copy " +
    "or share the URL with anyone.",
  "signin.warningExplain":
    "That message and the redirect that follows both come from Microsoft, not " +
    "from this station. The address contains no password: it carries a one-time " +
    "code that only this station can redeem and that expires within minutes. " +
    "Microsoft shows the warning because attackers do ask people for exactly " +
    "this address. Pasting it here is the intended use. Give it to nobody who " +
    "asked you for it, and to no chat or support channel.",
  "signin.warningSteps": "What to do on that page:",
  "signin.warningStep1":
    "Copy the whole address from the address bar immediately. It looks like " +
    "https://login.microsoftonline.com/common/oauth2/nativeclient?code=M.C5...",
  "signin.warningStep2":
    "The page redirects itself to /common/wrongplace after a few seconds. If " +
    "that happened, the address is gone from the bar: open the browser history " +
    "(Ctrl+H), find the entry containing code=, and copy its link address.",
  "signin.warningStep3": "Paste it into the field below and press Connect.",
  "signin.warningNoFix":
    "There is no cleaner way at the moment. The redirect happens inside " +
    "Microsoft's page and cannot be prevented from here, which is why the code " +
    "method above exists.",
  "signin.deviceTitle": "Enter this code at Microsoft",
  "signin.deviceStep1": "Open the Microsoft page:",
  "signin.deviceStep2": "Enter this code there and confirm the sign-in:",
  "signin.deviceWaiting": "Waiting for you to confirm the sign-in at Microsoft...",
  "signin.deviceCopy": "Copy code",
  "signin.deviceCopied": "Code copied to the clipboard.",
  "signin.deviceExpired":
    "The code was not confirmed in time, or Microsoft refused this method. " +
    "Start again, or switch to the other method.",
  "signin.step3Title": "Paste the address of that page here.",
  "signin.step3Text":
    "Copy the full URL from the browser's address bar. It starts with " +
    "https://login.microsoftonline.com/… and contains code=…",
  "signin.pastePlaceholder": "https://login.microsoftonline.com/common/oauth2/nativeclient?code=…",
  "signin.connect": "Connect",
  "signin.success": "{name} is signed in.",
  "signin.clientRejected": "Microsoft accepted the URL, but the sync client rejected it:",
  "signin.failed": "Sign-in failed: {error}",

  "logs.title": "Log",
  "logs.hint": "Streams live while the sync client runs. Scroll up to pause following.",
  "logs.empty": "No log lines yet.",
  "logs.jump": "Jump to latest",
  "logs.hideRoutine": "Hide routine lines",
  "logs.hideRoutineHint":
    "A sync with a folder selection reports every remote item it leaves alone " +
    "and every item it includes, and each check of the local data confirms every unchanged file and folder " +
    "on two lines. That is normal, and on a large account it buries everything " +
    "else, so those lines are hidden by default. Files on this server that are " +
    "being left behind, and items that did change, are never hidden.",
  "logs.hidden": "{n} routine lines hidden",
  "logs.label": "Log of {name}",

  "picker.title": "Your folders",
  "picker.hint":
    "Tick a folder to add it to the rules below, untick it to remove its rule. " +
    "The list is a snapshot: after creating folders in OneDrive, use Reload " +
    "list, which fetches it again and downloads nothing.",
  "picker.notSynced":
    "No folder list yet. Use \"Look at the folders first\" on the card above: " +
    "that asks Microsoft what is in this account without downloading anything, " +
    "and fills this list. You can also write the rules by hand.",
  "picker.busy":
    "The client is writing to its database right now, so the list cannot be " +
    "read. Try again in a moment.",
  "picker.unreadable":
    "The folder list could not be read. The rules below still work.",
  "picker.truncated": "Only part of the list is shown, this account has a lot of folders.",
  "picker.empty":
    "The client knows no folders for this account yet. That is expected right " +
    "after a resync that has not finished, and for an account whose drive is " +
    "empty. Reload once the sync has run.",
  "picker.sourceLocal":
    "Listing the folders that are already on this server, which is only what the " +
    "current selection covers. Use Reload list to fetch the full list from " +
    "Microsoft.",
  "setup.needed": "Choose what to sync before the first sync starts",
  "setup.needsHint":
    "Nothing has been downloaded yet. This account syncs everything unless you " +
    "narrow it down, and on a large account that is a lot of data, so the " +
    "decision comes first. The folder list is fetched automatically after a " +
    "sign-in; if it is missing, fetch it again below.",
  "setup.discover": "Fetch the folder list",
  "setup.discoverThen":
    "Folder list ready. Open Folders, tick what you want, save, then press Start.",
  "setup.discoverHint":
    "Look at the folders first: asks Microsoft what is in this account and " +
    "downloads nothing. Afterwards you pick what to sync. Takes a moment on a " +
    "large account; the log shows the progress.",
  "setup.discovering":
    "Reading the folder list from Microsoft. Nothing is being downloaded. The " +
    "log shows the progress; on a large account this takes a moment.",
  "setup.syncAll": "Sync everything",
  "setup.syncAllHint": "Sync everything: start right away and take the whole account.",
  "setup.chooseFolders": "Choose folders",
  "setup.ready":
    "The folder list is ready. Open Folders, tick what you want, save, and then " +
    "press Start.",
  "picker.discovering":
    "Still looking at the account. The list appears when that finishes; the log " +
    "shows the progress.",
  "skips.title": "Not backed up: {n} local items outside your selection",
  "skips.hint":
    "These sit on this server and are never uploaded, because your folder " +
    "selection does not cover them. They exist nowhere else unless you have " +
    "another copy. Either add the folder to the selection, or move the files " +
    "somewhere the station does not manage.",
  "skips.more": "and {n} more",
  "picker.localOnly": "only here",
  "picker.localOnlyTitle":
    "This folder exists on this server but not in OneDrive. It is only uploaded " +
    "once it is part of the selection; until then it has no copy anywhere else.",
  "picker.unprotected":
    "{n} folder(s) exist only on this server and are not in your selection. Tick " +
    "them to have them uploaded, or move them out of the data path.",
  "picker.reload": "Reload list",
  "picker.expand": "Expand",
  "picker.collapse": "Collapse",
  "folders.title": "Folder selection (sync_list)",
  "folders.rule1": "One rule per line. Lines starting with # are comments.",
  "folders.rule2": "Exclusions start with ! and must come first, they win over inclusions.",
  "folders.rule3":
    "A leading / anchors a rule to the root of the drive. Without it, the rule " +
    "matches anywhere in the tree, which is much slower to evaluate.",
  "folders.rule4": "An empty list syncs everything.",
  "folders.example": "Example:",
  "folders.warn":
    "Saving restarts this account with --resync, which the client requires after " +
    "every change.",
  "folders.warnRemoval":
    "Anything you remove from the selection is also removed from this server on " +
    "the next sync. Those files stay in OneDrive, but their local copies under " +
    "the data path are deleted. Use Dry run first to see what would happen.",
  "folders.save": "Save and resync",
  "folders.dryRun": "Dry run",
  "folders.dryRunHint": "Preview what the current rules would sync, without changing anything.",
  "folders.savedResync": "Selection saved. The account is restarting with a resync.",
  "folders.savedIdle": "Selection saved. It takes effect on the next start.",
  "folders.editorLabel": "sync_list rules for {name}",

  "tools.title": "Tools",
  "tools.diagnostics": "Diagnostics",
  "tools.diagnosticsHint": "Read-only queries answered by the sync client.",
  "tools.status": "Sync status",
  "tools.quota": "Quota",
  "tools.config": "Show config",
  "tools.consent": "Admin consent URL",
  "tools.consentHint":
    "For tenants where an administrator must approve the application first. Send " +
    "the URL below to your administrator.",
  "tools.running": "Running…",
  "tools.noOutput": "(no output)",
  "tools.maintenance": "Maintenance",
  "tools.autoStart": "Start automatically after sign-in and when the container starts",
  "tools.autoStartSaved": "Auto-start updated.",
  "tools.interval": "Check for remote changes every",
  "tools.intervalUnit": "minutes",
  "tools.intervalHint":
    "How often this account asks Microsoft for changes. Local edits are picked up " +
    "immediately regardless. Five minutes is the lowest the sync client accepts. " +
    "Saving restarts this account.",
  "tools.intervalSave": "Save interval",
  "tools.intervalSaved": "Interval set to {minutes} minutes.",
  "tools.intervalInvalid": "Enter a whole number of minutes, at least 5 and at most 1440.",
  "tools.resync": "Resync now",
  "tools.resyncHint":
    "Restarts the client with --resync: the account state is re-read from " +
    "Microsoft. Local files are not deleted.",
  "tools.repairModes": "Repair file permissions",
  "tools.repairModesHint":
    "Versions up to 0.6.0 saved synced files readable by their owner only, so an " +
    "SMB share could not open them. This sets files at exactly 0600 and folders " +
    "at exactly 0700 in this account's folder to the modes UMASK gives. New " +
    "downloads get those modes on their own.",
  "tools.repairModesConfirm":
    "Change every file at 0600 and every folder at 0700 in this account's folder " +
    "to the UMASK modes? Anything you made private on purpose with those modes " +
    "becomes readable as well.",
  "tools.repairModesRunning": "Repairing permissions…",
  "tools.repairModesDone": "Changed {files} and {folders} to {fileMode} and {folderMode}.",
  "tools.repairModesNothing": "Nothing to change, no file at 0600 and no folder at 0700.",
  "tools.repairModesFailed": "{failed} could not be checked or changed, see the container log.",
  "tools.fileOne": "1 file",
  "tools.fileMany": "{n} files",
  "tools.folderOne": "1 folder",
  "tools.folderMany": "{n} folders",
  "tools.entryOne": "1 entry",
  "tools.entryMany": "{n} entries",
  "tools.danger": "Danger zone",
  "tools.signOut": "Sign out from Microsoft",
  "tools.signOutConfirm":
    'Sign "{name}" out from Microsoft?\n\nSyncing stops and the stored sign-in is ' +
    "removed. Synced files stay on disk. You can sign in again at any time.",
  "tools.signedOut": "{name} was signed out from Microsoft.",
  "tools.delete": "Delete account…",
  "tools.deleteTitle": 'Delete "{name}"?',
  "tools.deleteText":
    "The account is removed from the station: its sign-in, settings and folder " +
    "selection are deleted. This cannot be undone.",
  "tools.deleteData": "Also delete the synced files in {path}",
  "tools.deleteConfirm": "Delete account",
  "tools.deleteConfirmWithData": "Delete account and files",
  "tools.deleted": "{name} was deleted.",

  "add.title": "Add an account",
  "add.hint":
    "Each account gets its own folder below the data volume and its own sign-in. " +
    "A SharePoint document library counts as an account of its own.",
  "add.name": "Display name",
  "add.namePlaceholder": "Work business",
  "add.type": "Type",
  "add.driveId": "Drive ID",
  "add.submit": "Create account",
  "add.created": "Account created. Next: sign in to Microsoft.",

  "lookup.title": "Find the drive ID",
  "lookup.hint":
    "Queries the document libraries of a site with the credentials of an account " +
    "that is already signed in, usually a business account of the same tenant. " +
    "Click a result to fill in its drive ID.",
  "lookup.source": "Signed-in account",
  "lookup.site": "Site name or library URL",
  "lookup.usedSite": "Searched for the site {site}.",
  "lookup.attemptNoToken":
    "The account has no stored sign-in, so the lookup could not be repeated in a "
    + "separate directory. Sign the account in again.",
  "lookup.attemptStillRefused":
    "The client demanded a resync even in a directory of its own, which it should "
    + "have no reason to. Start this account once and let it finish a run, then try "
    + "the lookup again.",
  "lookup.attemptIsolated": "The account owed a resync, so the lookup ran in a directory of its own.",
  "lookup.sitePlaceholder": "Marketing",
  "lookup.run": "Look up",
  "lookup.none": "No signed-in account yet, sign in with a business account first.",
  "lookup.foundOne": "Found 1 document library:",
  "lookup.foundMany": "Found {n} document libraries:",
  "lookup.raw": "No drive ID recognised, the raw client output is shown below.",
  "lookup.use": "Use",
  "lookup.filled": "Drive ID filled in.",

  "session.title": "Web UI session",
  "session.changePassword": "Change the web UI password",
  "session.currentPassword": "Current password",
  "session.newPassword": "New password",
  "session.repeatPassword": "Repeat new password",
  "session.changeSubmit": "Change password",
  "session.changed": "Password changed. All other sessions were signed out.",
  "session.logout": "Sign out of the web UI",

  // API reason codes, mapped to sentences a person can act on. Unknown codes
  // fall back to errors.generic with the raw code, so nothing is ever silent.
  "errors.generic": "Request failed ({code}).",
  "errors.fieldPrefix": "{field}: {message}",
  "errors.sessionExpired": "Your session expired. Sign in again.",
  "errors.unauthorized": "Your session expired. Sign in again.",
  "errors.invalid-password": "Wrong password.",
  "errors.not-authenticated": "This account is not signed in to Microsoft yet.",
  "errors.cross-origin-request": "The request did not come from this web UI and was refused.",
  "errors.repair-running": "A permission repair of this account is already running.",
  "errors.discovery-running": "The folder list is still being read. Start the account once it is done.",
  "errors.already-configured": "A password is already configured.",
  "errors.already-exists": "An account with this name already exists.",
  "errors.required": "This field is required.",
  "errors.required-for-sharepoint": "A SharePoint library needs a drive ID.",
  "errors.invalid-length": "This value is too short or too long.",
  "errors.invalid-characters": "This value contains characters that are not allowed.",
  "errors.invalid-type": "Unknown account type.",
  "errors.unknown-instance": "This account no longer exists.",
  "errors.not-a-url": "That is not a URL. Paste the full address from the address bar.",
  "errors.invalid-scheme": "The pasted URL must start with http:// or https://.",
  "errors.device-auth-unavailable-for-personal":
    "Microsoft does not allow the code method for personal accounts. Use the " +
    "other sign-in method.",
  "errors.unexpected-host":
    "That URL does not look like the Microsoft redirect. Paste the address of the " +
    "blank page you landed on after signing in, not the sign-in link itself.",
  "errors.missing-code":
    "The pasted URL carries no authorisation code. Make sure to copy the address " +
    "after signing in, not before.",
  "errors.no-pending-sign-in": "This sign-in attempt expired. Start it again.",
  "errors.too-large": "The rule list is too large.",
  "errors.too-many-lines": "The rule list has too many lines.",
  "errors.internal-error": "The station hit an internal error. Check the container log.",

  // Field names for errors.fieldPrefix.
  "fields.name": "Display name",
  "fields.driveId": "Drive ID",
  "fields.password": "Password",
  "fields.responseUrl": "Pasted URL",
  "fields.syncList": "Rule list",
  "fields.site": "Site",
};

/** The active string table. Swap this reference to translate the UI. */
const strings = en;

/**
 * Look up a user-facing string and fill `{placeholder}` slots.
 * @param {string} key Dotted string id.
 * @param {Record<string, string|number>} [params] Placeholder values.
 * @returns {string} The resolved string, or the key itself when missing so a
 *   forgotten entry is visible instead of blank.
 */
function t(key, params = {}) {
  let text = strings[key];
  if (text === undefined) return key;
  for (const [name, value] of Object.entries(params)) {
    text = text.replaceAll(`{${name}}`, String(value));
  }
  return text;
}

/** Apply the string table to the static markup (data-i18n* attributes). */
function applyStaticStrings() {
  for (const node of document.querySelectorAll("[data-i18n]")) {
    node.textContent = t(node.dataset.i18n);
  }
  for (const node of document.querySelectorAll("[data-i18n-placeholder]")) {
    node.setAttribute("placeholder", t(node.dataset.i18nPlaceholder));
  }
}

// --- DOM helpers ------------------------------------------------------------

const $ = (id) => document.getElementById(id);

/**
 * Build an element. Text always goes through textContent, so callers cannot
 * accidentally inject markup.
 * @param {string} tag Tag name.
 * @param {{text?: string, className?: string, attrs?: Record<string, string>}} [opts] Options.
 * @param {...(Node|null|undefined)} children Child nodes; null/undefined are skipped.
 * @returns {HTMLElement} The new element.
 */
function el(tag, opts = {}, ...children) {
  const node = document.createElement(tag);
  if (opts.text !== undefined) node.textContent = opts.text;
  if (opts.className) node.className = opts.className;
  for (const [key, value] of Object.entries(opts.attrs || {})) node.setAttribute(key, value);
  for (const child of children) if (child) node.append(child);
  return node;
}

/**
 * Build a button with a click handler that disables the button while the
 * (possibly async) handler runs and surfaces failures as a toast. Used for
 * every one-shot action so no action can be double-fired.
 * @param {string} label Button label.
 * @param {string} className Extra class names.
 * @param {() => (void|Promise<void>)} handler Click handler.
 * @returns {HTMLButtonElement} The button.
 */
function actionButton(label, className, handler) {
  const button = el("button", { text: label, className, attrs: { type: "button" } });
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await handler();
    } catch (err) {
      toast("err", describeError(err));
    } finally {
      // The button may have been removed by a re-render meanwhile; that is fine.
      button.disabled = false;
    }
  });
  return button;
}

/**
 * Show or update an inline message paragraph.
 * @param {HTMLElement} node The .msg element.
 * @param {"ok"|"err"|"info"} kind Visual style.
 * @param {string} text Message text.
 */
function setMsg(node, kind, text) {
  node.className = `msg ${kind}`;
  node.textContent = text;
  node.hidden = false;
}

/** Hide an inline message paragraph. */
function clearMsg(node) {
  node.hidden = true;
  node.textContent = "";
}

/** @returns {boolean} Whether the user prefers reduced motion. */
function reducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Copy text to the clipboard, with a fallback for plain HTTP.
 *
 * navigator.clipboard only exists in a secure context, meaning HTTPS or
 * localhost. This station is normally reached as http://server:8485 on a LAN,
 * so on the machines it was built for the modern API is simply absent, and
 * calling it throws. The deprecated execCommand path still works there.
 *
 * @param {string} text Text to place on the clipboard.
 * @returns {Promise<boolean>} True when the text was copied.
 */
async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Permission denied or a non-secure context that still exposes the API.
    }
  }

  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  // Off screen but focusable: a hidden element cannot be selected.
  area.style.position = "fixed";
  area.style.top = "-1000px";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  }
  area.remove();
  return copied;
}

// --- Toasts -----------------------------------------------------------------

/**
 * Show a transient status message in the corner. The container is an
 * aria-live region, so screen readers announce it too.
 * @param {"ok"|"err"|"info"} kind Visual style.
 * @param {string} text Message text.
 */
function toast(kind, text) {
  const container = $("toasts");
  // Keep the stack short; the oldest message is the least interesting one.
  while (container.children.length >= 4) container.firstChild.remove();
  const node = el("div", { text, className: `toast ${kind}`, attrs: { role: "status" } });
  node.addEventListener("click", () => node.remove());
  container.append(node);
  setTimeout(() => node.remove(), kind === "err" ? 9000 : 6000);
}

// --- API helper -------------------------------------------------------------

/**
 * Call the JSON API.
 * @param {string} path API path.
 * @param {{method?: string, body?: object}} [opts] Request options.
 * @returns {Promise<object>} Parsed response body.
 * @throws {Error} With the API reason code as message on a non-2xx response;
 *   `field` and `status` are attached for the callers that need them.
 */
async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || "GET",
    headers: { "Content-Type": "application/json" },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `http-${res.status}`);
    err.field = data.field;
    err.status = res.status;
    // A 401 outside the login form means the session cookie died. Send the
    // user back to the login view instead of failing every action silently.
    if (res.status === 401 && path !== "/api/login") {
      showView("login");
      toast("err", t("errors.sessionExpired"));
    }
    throw err;
  }
  return data;
}

/**
 * Turn an API error into a sentence, using the reason-code table and the
 * offending field when the server names one.
 * @param {Error & {field?: string}} err Error thrown by api().
 * @returns {string} Human readable message.
 */
function describeError(err) {
  const mapped = strings[`errors.${err.message}`];
  const message = mapped !== undefined ? mapped : t("errors.generic", { code: err.message });
  const fieldName = err.field ? strings[`fields.${err.field}`] : undefined;
  // Only prefix the field when it adds information the sentence lacks.
  if (fieldName && !["responseUrl", "password"].includes(err.field)) {
    return t("errors.fieldPrefix", { field: fieldName, message });
  }
  return message;
}

// --- Views ------------------------------------------------------------------

/**
 * Show exactly one of the three top level views and keep the event stream in
 * step: it only makes sense (and only authenticates) in the main view.
 * @param {"setup"|"login"|"main"} name View to show.
 */
function showView(name) {
  for (const view of ["setup", "login", "main"]) {
    $(`view-${view}`).hidden = view !== name;
  }
  if (name === "main") {
    startEventStream();
  } else {
    stopEventStream();
  }
  // Put the cursor where the next keystroke belongs.
  if (name === "login") $("login-password").focus();
  if (name === "setup") $("setup-password").focus();
}

/** The station-wide data directory, from /api/state, for display purposes. */
let dataDir = "";

/** Load the station state and render the matching view. */
async function refreshState() {
  const state = await api("/api/state");
  dataDir = state.dataDir || "";
  const parts = [`v${state.version}`];
  // The build stamp is what tells an operator whether an update took effect:
  // the package version is identical across every rebuild.
  if (state.build) parts.push(t("app.metaBuild", { ref: state.build }));
  if (state.clientVersion) parts.push(t("app.metaClient", { version: state.clientVersion }));
  $("meta").textContent = parts.join(" · ");

  if (state.setupNeeded) return showView("setup");
  if (!state.authed) return showView("login");
  showView("main");
  await refreshInstances();
}

// --- Account model and card registry ---------------------------------------

/** Latest instance records from the API, keyed by id. Panel handlers read from
 * here so they always act on current data even though panels are not re-built. */
const model = new Map();

/**
 * Rendered cards, keyed by instance id.
 * @type {Map<string, {root: HTMLElement, summary: HTMLElement, panels: HTMLElement, open: string|null}>}
 */
const cards = new Map();

/** Guard against overlapping refreshes: the last one wins. */
let refreshSeq = 0;

/** Reload the instance list and reconcile the cards with it. */
async function refreshInstances() {
  const seq = ++refreshSeq;
  const list = await api("/api/instances");
  if (seq !== refreshSeq) return; // a newer refresh already landed

  for (const instance of list) model.set(instance.id, instance);

  const container = $("instances");
  $("empty-state").hidden = list.length > 0;
  $("accounts-count").textContent = list.length
    ? t(list.length === 1 ? "accounts.countOne" : "accounts.countMany", {
        n: list.length,
        dir: dataDir,
      })
    : "";

  // Reconcile: create/update cards in list order, drop the ones that vanished.
  const seen = new Set();
  list.forEach((instance, index) => {
    seen.add(instance.id);
    let card = cards.get(instance.id);
    if (!card) {
      card = createCard(instance.id);
      cards.set(instance.id, card);
    }
    updateSummary(card, instance);
    // Only move nodes when the order actually changed: re-inserting an element
    // that contains the focused input would blur it.
    if (container.children[index] !== card.root) {
      container.insertBefore(card.root, container.children[index] || null);
    }
  });
  for (const [id, card] of cards) {
    if (!seen.has(id)) {
      card.root.remove();
      cards.delete(id);
      model.delete(id);
    }
  }

  fillLookupSources(list);
}

/** Debounced refresh for SSE state events, which arrive in bursts. */
let refreshTimer = null;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => refreshInstances().catch(() => {}), 150);
}

/**
 * Create the persistent shell of an account card. The summary region is filled
 * by updateSummary(); the panels region belongs to the panel functions.
 * @param {string} id Instance id.
 * @returns {{root: HTMLElement, summary: HTMLElement, panels: HTMLElement, open: string|null}} Card handle.
 */
function createCard(id) {
  const summary = el("div", { className: "acc-summary" });
  const panels = el("div", { className: "acc-panels", attrs: { id: `panels-${id}` } });
  const root = el("article", { className: "account", attrs: { "data-id": id } }, summary, panels);
  return { root, summary, panels, open: null };
}

// --- Status derivation ------------------------------------------------------

/**
 * Format a duration for the status pill.
 * @param {number} ms Milliseconds.
 * @returns {string} A short duration like "5 min" or "3 h".
 */
function formatDuration(ms) {
  const min = Math.floor(ms / 60000);
  if (min < 1) return "<1 min";
  if (min < 120) return `${min} min`;
  const hours = Math.floor(min / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.floor(hours / 24)} d`;
}

/**
 * Describe how the last client run ended.
 * @param {{code: number|null, signal: string|null}|null} lastExit Exit info.
 * @returns {string} e.g. "exit code 1" or "signal SIGKILL".
 */
function formatExit(lastExit) {
  if (!lastExit) return t("status.exitCode", { code: "?" });
  if (lastExit.code !== null && lastExit.code !== undefined) {
    return t("status.exitCode", { code: lastExit.code });
  }
  return t("status.exitSignal", { signal: lastExit.signal || "?" });
}

/**
 * Derive the at-a-glance state of an instance: the pill and, when something is
 * wrong, an alert line that is visible without opening anything.
 * @param {object} instance Instance as returned by the API.
 * @returns {{cls: string, label: string, alert: string|null}} Display state.
 */
function statusFor(instance) {
  const rt = instance.runtime;

  // Work in progress outranks everything below. During a sign-in, and during
  // the dry-run fallback of a folder listing, the client process is stopped:
  // reporting "Stopped" while the card itself says it is fetching the folder
  // list is the one reading that is plainly wrong.
  if (instance.signInPending) {
    return { cls: "busy", label: t("status.signingIn"), alert: null, busy: true };
  }
  if (!instance.authenticated) {
    return { cls: "warn", label: t("status.notSignedIn"), alert: null };
  }
  // The token file is there, but the client refused it and asked for a new
  // sign-in. Without this the card read "Running" while nothing synced.
  if (rt.signInRequired) {
    return { cls: "warn", label: t("status.signInRequired"), alert: t("account.signInRequiredAlert") };
  }
  if (instance.discovering) {
    return { cls: "busy", label: t("status.discovering"), alert: null, busy: true };
  }
  if (rt.running) {
    const up = formatDuration(Date.now() - rt.startedAt);
    return {
      cls: "ok",
      label: `${t("status.running")} · ${t("status.up", { duration: up })}`,
      alert: null,
    };
  }
  if (rt.wantRunning && rt.failures > 0) {
    return {
      cls: "err",
      label: t("status.retrying"),
      alert: t("account.failingAlert", { n: rt.failures, exit: formatExit(rt.lastExit) }),
    };
  }
  if (rt.wantRunning) {
    return { cls: "info", label: t("status.starting"), alert: null, busy: true };
  }
  // Stopped. A non-zero exit code deserves a visible note: the user may not
  // know why syncing ended. Signal exits are excluded because a manual stop
  // terminates the client with a signal, which is not an error.
  // The station records whether it asked for the stop. Judging by exit code
  // alone would not work: the client handles SIGINT itself and exits with 130,
  // which is indistinguishable from a genuine failure from the outside.
  const crashed =
    rt.lastExit &&
    !rt.lastExit.requested &&
    typeof rt.lastExit.code === "number" &&
    rt.lastExit.code !== 0;
  return {
    cls: "neutral",
    label: t("status.stopped"),
    alert: crashed ? t("account.stoppedAfterExit", { exit: formatExit(rt.lastExit) }) : null,
  };
}

// --- Card summary -----------------------------------------------------------

/**
 * One line from the client's own status file: what the running client is doing
 * and how its last cycle went. The server only passes the file on when it
 * belongs to the running process, so null simply means there is nothing to say.
 * @param {object|null} monitor The instance's monitor status.
 * @returns {HTMLElement|null} The line, or null.
 */
function monitorLine(monitor) {
  if (!monitor) return null;
  const ago = (ms) => formatDuration(Date.now() - ms);
  const parts = [];
  let warn = false;
  if (monitor.state === "syncing") {
    parts.push(
      monitor.cycleStartedAt
        ? t("monitor.syncing", { ago: ago(monitor.cycleStartedAt) })
        : t("monitor.syncingNow")
    );
  } else if (monitor.state === "idle") {
    parts.push(
      monitor.lastSuccessAt
        ? t("monitor.idle", { ago: ago(monitor.lastSuccessAt) })
        : t("monitor.idleNever")
    );
  } else if (monitor.state === "degraded" && monitor.lastCycle) {
    warn = true;
    parts.push(
      t("monitor.degraded", {
        ago: ago(monitor.lastCycle.completedAt),
        result: monitor.lastCycle.result.replaceAll("_", " "),
      })
    );
  } else {
    parts.push(t("monitor.starting"));
  }
  if (monitor.reachable === false) {
    warn = true;
    parts.push(t("monitor.unreachable"));
  }
  const { download, upload } = monitor.failures;
  if (download || upload) {
    warn = true;
    parts.push(t("monitor.failures", { download, upload }));
  }
  return el("p", { text: parts.join(" · "), className: `acc-monitor${warn ? " warn" : ""}` });
}

/**
 * Rebuild the summary region of a card from the latest instance record.
 * Never touches the panels region (see the rendering model note on top).
 * @param {{root: HTMLElement, summary: HTMLElement, open: string|null}} card Card handle.
 * @param {object} instance Instance record.
 */
function updateSummary(card, instance) {
  const status = statusFor(instance);
  const summary = card.summary;
  summary.replaceChildren();

  // Title row: name, type chip, status pill.
  const title = el(
    "div",
    { className: "acc-title" },
    el("h3", { text: instance.name }),
    el("span", { text: t(`type.${instance.type}`), className: `chip type-${instance.type}` })
  );
  const pill = el(
    "span",
    {
      className: `pill ${status.cls}${status.busy ? " busy-anim" : ""}`,
      // Screen readers get told the region updates on its own, rather than the
      // animation carrying the whole message.
      attrs: status.busy ? { "aria-live": "polite" } : {},
    },
    el("span", { className: "pill-dot", attrs: { "aria-hidden": "true" } }),
    el("span", { text: status.label })
  );
  summary.append(el("div", { className: "acc-head" }, title, pill));

  // Meta row: data path plus small state chips.
  const meta = el("div", { className: "acc-meta" }, el("code", { text: instance.dataPath }));
  if (instance.runtime.resyncPending) {
    meta.append(el("span", { text: t("status.resyncQueued"), className: "chip resync" }));
  }
  summary.append(meta);

  const monitor = monitorLine(instance.monitor);
  if (monitor) summary.append(monitor);

  // Failure states must be visible without opening anything.
  if (status.alert) {
    summary.append(el("p", { text: status.alert, className: "acc-alert", attrs: { role: "alert" } }));
  }

  // Files on this server that the selection leaves unprotected. Reported on the
  // card because nothing else would ever mention them: the client skips them
  // silently, and the user has no reason to suspect it.
  const skipped = instance.runtime.localSkips || [];
  if (skipped.length) {
    const box = el("div", { className: "skip-warning" });
    box.append(
      el("strong", { text: t("skips.title", { n: skipped.length }) }),
      el("p", { text: t("skips.hint"), className: "hint" })
    );
    const list = el("ul", { className: "skip-list" });
    for (const path of skipped.slice(0, 10)) list.append(el("li", { text: path }));
    box.append(list);
    if (skipped.length > 10) {
      box.append(el("p", { text: t("skips.more", { n: skipped.length - 10 }), className: "hint" }));
    }
    summary.append(box);
  }

  // A signed-in account that never confirmed its selection gets the choice
  // here, on the card, rather than starting to download behind the user.
  if (instance.authenticated && !instance.setupComplete) {
    summary.append(buildSetupChoice(card, instance));
  }

  // Action row. The primary slot depends on the account state; the disclosure
  // toggles are always there so logs and folders stay reachable in any state.
  const actions = el("div", { className: "acc-actions" });
  if (!instance.authenticated || instance.runtime.signInRequired) {
    actions.append(
      toggleButton(card, "signin", t("action.signIn"), "primary", () => openSignInPanel(card, instance.id))
    );
  } else if (instance.runtime.running || instance.runtime.wantRunning) {
    actions.append(
      actionButton(t("action.stop"), "", async () => {
        await api(`/api/instances/${instance.id}/stop`, { method: "POST" });
        scheduleRefresh();
      })
    );
  } else {
    actions.append(
      actionButton(t("action.start"), "primary", async () => {
        // The server refuses to start an account with no selection unless the
        // full download is accepted explicitly, because an empty selection
        // means the entire account to the sync client.
        try {
          await api(`/api/instances/${instance.id}/start`, { method: "POST" });
        } catch (err) {
          if (err.message !== "selection-empty") throw err;
          if (!window.confirm(t("start.noSelectionConfirm", { name: instance.name }))) return;
          await api(`/api/instances/${instance.id}/start`, {
            method: "POST",
            body: { acceptFullSync: true },
          });
        }
        scheduleRefresh();
      })
    );
  }
  actions.append(
    toggleButton(card, "logs", t("action.logs"), "", () => openLogPanel(card, instance.id)),
    toggleButton(card, "folders", t("action.folders"), "", () => openFoldersPanel(card, instance.id)),
    toggleButton(card, "tools", t("action.tools"), "", () => openToolsPanel(card, instance.id))
  );
  summary.append(actions);
}

/**
 * Build a disclosure toggle for one of the card panels: clicking opens the
 * panel (closing whichever was open) or closes it when already open.
 * @param {object} card Card handle.
 * @param {string} name Panel name.
 * @param {string} label Button label.
 * @param {string} className Extra classes.
 * @param {() => void} open Builder invoked when the panel should open.
 * @returns {HTMLButtonElement} The toggle button.
 */
function toggleButton(card, name, label, className, open) {
  const active = card.open === name;
  const button = el("button", {
    text: label,
    className: `${className} ${active ? "active" : ""}`.trim(),
    attrs: {
      type: "button",
      "aria-expanded": String(active),
      "aria-controls": card.panels.id,
    },
  });
  button.addEventListener("click", () => {
    if (card.open === name) closePanel(card);
    else open();
  });
  return button;
}

/**
 * Close whatever panel is open on a card. Closing a pending sign-in also
 * cancels the attempt server-side, so no orphaned auth flow keeps the client
 * config locked (cancel on a non-pending attempt is a harmless no-op).
 * @param {object} card Card handle.
 */
function closePanel(card) {
  // A sign-in in progress is deliberately NOT cancelled here. The card is
  // rebuilt on every status change, so the panel can close without the user
  // meaning to, and cancelling would invalidate a device code they are in the
  // middle of typing at Microsoft. Only the explicit Cancel button aborts.
  card.open = null;
  card.panels.replaceChildren();
  syncToggles(card);
}

/**
 * Open a named panel on a card, replacing the currently open one.
 * @param {object} card Card handle.
 * @param {string} name Panel name.
 * @param {HTMLElement} content Panel content.
 */
function openPanel(card, name, content) {
  if (card.open === "signin" && name !== "signin") closePanel(card);
  card.open = name;
  card.panels.replaceChildren(content);
  syncToggles(card);
}

/** Re-render the summary so the toggle buttons reflect the open panel. */
function syncToggles(card) {
  const instance = model.get(card.root.dataset.id);
  if (instance) updateSummary(card, instance);
}

// --- Sign-in panel ----------------------------------------------------------

/**
 * Start the Microsoft sign-in for an instance and render the guided
 * copy-paste flow. This is the hardest moment of the whole product, hence the
 * numbered steps and the explicit "blank page is expected" explanation.
 * @param {object} card Card handle.
 * @param {string} id Instance id.
 */
/**
 * Ask which sign-in method to use, then run it.
 *
 * Two methods exist because neither is good enough alone. The device code is
 * far easier (nothing to copy back) but some tenants forbid that flow. The
 * redirect method works everywhere but ends on a page that warns about phishing
 * and then redirects itself away before most people manage to copy the address.
 *
 * @param {HTMLElement} card Instance card.
 * @param {string} id Instance id.
 */
async function openSignInPanel(card, id) {
  const panel = el("div", { className: "panel" });
  panel.append(el("h4", { text: t("signin.title") }));
  openPanel(card, "signin", panel);

  const body = el("div");

  // An attempt may already be waiting, for instance because the card was
  // rebuilt while the user was at Microsoft. Reopening must show that same
  // attempt: starting a new one would silently replace the code they are about
  // to type, and Microsoft rejects the previous one the moment it is replaced.
  try {
    const state = await api(`/api/instances/${id}/signin/state`);
    if (state.pending && state.mode === "device" && state.devicePrompt) {
      panel.append(body);
      await showDevicePrompt(card, id, body, state.devicePrompt);
      return;
    }
    if (state.pending && state.mode === "redirect") {
      // The redirect flow has nothing to poll; the user still has to paste the
      // address, so the form is rebuilt around the attempt already running.
      panel.append(body);
      await runRedirectSignIn(card, id, body, { resume: true });
      return;
    }
  } catch {
    // No state to resume: fall through to the chooser.
  }

  panel.append(buildMethodChooser(card, id, body), body);
}

/**
 * Build the method chooser and wire it to start the chosen flow.
 * @param {HTMLElement} card Instance card.
 * @param {string} id Instance id.
 * @param {HTMLElement} body Container the chosen flow renders into.
 * @returns {HTMLElement} The chooser.
 */
function buildMethodChooser(card, id, body) {
  const instanceType = model.get(id)?.type || "personal";
  const wrap = el("div", { className: "method-choice" });
  wrap.append(el("strong", { text: t("signin.method") }));

  const group = el("div", { className: "stack-sm" });
  /**
   * Add one method option.
   * @param {string} value Method identifier.
   * @param {string} labelKey Label string key.
   * @param {string} hintKey Explanation string key.
   * @param {boolean} checked Whether it starts selected.
   */
  const option = (value, labelKey, hintKey, checked, disabled = false) => {
    const input = el("input", {
      attrs: { type: "radio", name: `method-${id}`, id: `method-${id}-${value}`, value },
    });
    input.checked = checked;
    input.disabled = disabled;
    group.append(
      el(
        "label",
        { className: "check", attrs: { for: `method-${id}-${value}` } },
        input,
        el("span", {}, el("span", { text: t(labelKey) }), el("p", { text: t(hintKey), className: "hint" }))
      )
    );
  };

  // Microsoft blocks the device code grant for personal accounts on
  // applications it has not approved, and reports the refusal as an expired
  // code. Offering the choice there would send people through three failed
  // attempts before they suspect the method rather than themselves.
  const deviceUsable = instanceType !== "personal";
  option(
    "device",
    "signin.methodDevice",
    deviceUsable ? "signin.methodDeviceHint" : "signin.methodDeviceBlocked",
    deviceUsable,
    !deviceUsable
  );
  option("redirect", "signin.methodRedirect", "signin.methodRedirectHint", !deviceUsable);
  wrap.append(group);

  const startButton = el("button", {
    text: t("signin.start"),
    className: "primary",
    attrs: { type: "button" },
  });
  startButton.addEventListener("click", async () => {
    const chosen = wrap.querySelector(`input[name="method-${id}"]:checked`)?.value || "device";
    startButton.disabled = true;
    wrap.hidden = true;
    body.replaceChildren(el("p", { text: t("signin.preparing"), className: "hint" }));
    try {
      if (chosen === "device") await runDeviceSignIn(card, id, body);
      else await runRedirectSignIn(card, id, body);
    } catch (err) {
      // Back to the chooser: the other method may well work where this failed.
      wrap.hidden = false;
      startButton.disabled = false;
      body.replaceChildren();
      toast("err", describeError(err));
    }
  });

  wrap.append(el("div", { className: "form-actions" }, startButton));
  return wrap;
}

/**
 * Device code flow: show the code, then poll until the client is done.
 *
 * The client polls Microsoft itself in this flow, so the station only watches
 * for it to finish. Nothing is copied back from the browser.
 *
 * @param {HTMLElement} card Instance card.
 * @param {string} id Instance id.
 * @param {HTMLElement} body Container to render into.
 */
async function runDeviceSignIn(card, id, body) {
  const started = await api(`/api/instances/${id}/signin/begin`, {
    method: "POST",
    body: { useDeviceAuth: true },
  });
  if (card.open !== "signin") return; // toggled away while we waited
  await showDevicePrompt(card, id, body, started);
}

/**
 * Render the device code and wait for the client to finish.
 *
 * Separate from starting the flow so that reopening the panel can show an
 * attempt that is already running, with the code the user was given, instead of
 * requesting a fresh one and invalidating theirs.
 *
 * @param {HTMLElement} card Instance card.
 * @param {string} id Instance id.
 * @param {HTMLElement} body Container to render into.
 * @param {{verificationUrl: string, userCode: string}} prompt What to show.
 */
async function showDevicePrompt(card, id, body, prompt) {
  const { verificationUrl, userCode } = prompt;
  const steps = el("ol", { className: "signin-steps" });

  const openLink = el("a", {
    text: t("signin.open"),
    className: "button primary",
    attrs: { href: verificationUrl, target: "_blank", rel: "noopener noreferrer" },
  });
  steps.append(
    el(
      "li",
      {},
      el("strong", { text: t("signin.deviceStep1") }),
      el("div", { className: "signin-actions" }, openLink),
      el("p", { text: verificationUrl, className: "hint" })
    )
  );

  const code = el("code", { text: userCode, className: "device-code" });
  const copyCode = actionButton(t("signin.deviceCopy"), "", async () => {
    // The code is also selectable in the page, so a failure here is an
    // inconvenience rather than a dead end; say so instead of showing an error.
    const ok = await copyText(userCode);
    toast(ok ? "ok" : "info", ok ? t("signin.deviceCopied") : t("common.copyFailed"));
  });
  steps.append(
    el(
      "li",
      {},
      el("strong", { text: t("signin.deviceStep2") }),
      el("div", { className: "signin-actions" }, code, copyCode)
    )
  );

  const status = el("p", { text: t("signin.deviceWaiting"), className: "hint", attrs: { "aria-live": "polite" } });
  const cancel = el("button", { text: t("signin.abort"), attrs: { type: "button" } });
  cancel.addEventListener("click", async () => {
    // The only place a sign-in is thrown away on purpose.
    await api(`/api/instances/${id}/signin/cancel`, { method: "POST" }).catch(() => {});
    closePanel(card);
    scheduleRefresh();
  });

  body.replaceChildren(steps, status, el("div", { className: "form-actions" }, cancel));

  // Poll until the client reports an outcome. Each request waits a moment on
  // the server, so this is a handful of requests per minute rather than a busy
  // loop, and it stops as soon as the user closes the panel.
  while (card.open === "signin") {
    const res = await api(`/api/instances/${id}/signin/poll`, { method: "POST" });
    if (!res.done) continue;
    if (res.authenticated) {
      const name = model.get(id)?.name || id;
      card.open = null;
      card.panels.replaceChildren();
      toast("ok", t("signin.success", { name }));
      await refreshInstances();
      return;
    }
    status.className = "msg err";
    status.textContent = t("signin.deviceExpired");
    const out = el("pre", { className: "output", attrs: { tabindex: "0" } });
    out.textContent = res.text || t("tools.noOutput");
    body.append(out);
    return;
  }
}

/**
 * Redirect flow: open the Microsoft link, paste the resulting address back.
 * @param {HTMLElement} card Instance card.
 * @param {string} id Instance id.
 * @param {HTMLElement} body Container to render into.
 */
async function runRedirectSignIn(card, id, body, opts = {}) {
  // On resume the attempt is already running and its URL is known; asking to
  // begin again would replace it and invalidate the page the user has open.
  const started = opts.resume
    ? await api(`/api/instances/${id}/signin/state`)
    : await api(`/api/instances/${id}/signin/begin`, {
        method: "POST",
        body: { useDeviceAuth: false },
      });
  const authUrl = started.authUrl || started.devicePrompt?.verificationUrl || "";
  if (card.open !== "signin") return;

  const steps = el("ol", { className: "signin-steps" });

  // Step 1: open the link. The URL is a runtime API value, so it is set as a
  // property on an anchor we author, never interpolated into markup.
  const openLink = el("a", {
    text: t("signin.open"),
    className: "button primary",
    attrs: { href: authUrl, target: "_blank", rel: "noopener noreferrer" },
  });
  const copyBtn = actionButton(t("signin.copy"), "", async () => {
    const ok = await copyText(authUrl);
    toast(ok ? "ok" : "info", ok ? t("signin.copied") : t("common.copyFailed"));
  });
  steps.append(
    el(
      "li",
      {},
      el("strong", { text: t("signin.step1Title") }),
      el("div", { className: "signin-actions" }, openLink, copyBtn),
      el("p", { text: t("signin.step1Text"), className: "hint" })
    )
  );

  // Step 2: the warning Microsoft shows, quoted and explained. Without this,
  // people either abort or paste the address of the page they get redirected
  // to, which no longer carries the code.
  steps.append(el("li", {}, buildMicrosoftWarning()));

  // Step 3: the paste target.
  const input = el("input", {
    attrs: {
      type: "url",
      spellcheck: "false",
      placeholder: t("signin.pastePlaceholder"),
      "aria-label": t("signin.step3Title"),
    },
  });
  const errMsg = el("p", { className: "msg", attrs: { hidden: "" } });
  const errOut = el("pre", { className: "output", attrs: { hidden: "", tabindex: "0" } });

  const connect = el("button", { text: t("signin.connect"), className: "primary", attrs: { type: "button" } });
  const cancel = el("button", { text: t("common.cancel"), attrs: { type: "button" } });

  connect.addEventListener("click", async () => {
    clearMsg(errMsg);
    errOut.hidden = true;
    connect.disabled = true;
    try {
      const res = await api(`/api/instances/${id}/signin/complete`, {
        method: "POST",
        body: { responseUrl: input.value.trim() },
      });
      if (!res.authenticated) {
        // Microsoft's URL was fine but the client refused it; show the
        // client's own words, as text, so the user can see why.
        setMsg(errMsg, "err", t("signin.clientRejected"));
        errOut.textContent = res.text || t("tools.noOutput");
        errOut.hidden = false;
        connect.disabled = false;
        return;
      }
      const name = model.get(id)?.name || id;
      // The attempt is consumed: closing must not fire a cancel now.
      card.open = null;
      card.panels.replaceChildren();
      toast("ok", t("signin.success", { name }));
      await refreshInstances();
    } catch (err) {
      setMsg(errMsg, "err", t("signin.failed", { error: describeError(err) }));
      connect.disabled = false;
    }
  });
  cancel.addEventListener("click", () => closePanel(card));
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") connect.click();
  });

  steps.append(
    el(
      "li",
      {},
      el("strong", { text: t("signin.step3Title") }),
      el("p", { text: t("signin.step3Text"), className: "hint" }),
      input,
      el("div", { className: "form-actions" }, connect, cancel),
      errMsg,
      errOut
    )
  );

  body.replaceChildren(steps);
  input.focus();
}

/**
 * The quoted Microsoft warning and what to do about it.
 *
 * Quoting it verbatim is the point: the user is about to read those exact words
 * on a Microsoft page and needs to recognise them as expected rather than as a
 * sign that something went wrong.
 *
 * @returns {HTMLElement} The warning block.
 */
function buildMicrosoftWarning() {
  const box = el("div", { className: "ms-warning" });
  box.append(
    el("strong", { text: t("signin.warningTitle") }),
    el("p", { text: t("signin.warningIntro"), className: "hint" }),
    el("blockquote", { text: t("signin.warningQuote") }),
    el("p", { text: t("signin.warningExplain"), className: "hint" }),
    el("strong", { text: t("signin.warningSteps") })
  );

  const list = el("ol", { className: "warning-steps" });
  for (const key of ["signin.warningStep1", "signin.warningStep2", "signin.warningStep3"]) {
    list.append(el("li", { text: t(key) }));
  }
  box.append(list, el("p", { text: t("signin.warningNoFix"), className: "hint" }));
  return box;
}

// --- Log panel --------------------------------------------------------------

/** How many lines a log view keeps before trimming the oldest. */
const LOG_KEEP = 2000;

/**
 * Open the live log tail of an instance. The view follows new lines while the
 * user is at the bottom and stops following when they scroll up, with a
 * "jump to latest" affordance, so reading old lines never fights the stream.
 * @param {object} card Card handle.
 * @param {string} id Instance id.
 */
/**
 * The live filter of each open log view, absent while everything is shown. Kept
 * per view because the filter holds a line back until the next one arrives.
 * @type {WeakMap<HTMLElement, ReturnType<typeof routineLineFilter>>}
 */
const liveFilters = new WeakMap();

async function openLogPanel(card, id) {
  const name = model.get(id)?.name || id;
  const pre = el("pre", {
    className: "output log-view",
    attrs: { tabindex: "0", "aria-label": t("logs.label", { name }), "data-instance": id },
  });
  pre.dataset.pinned = "1";
  pre.dataset.count = "0";

  const jump = el("button", {
    text: t("logs.jump"),
    className: "jump",
    attrs: { type: "button", "data-role": "jump", hidden: "" },
  });
  jump.addEventListener("click", () => {
    pre.scrollTop = pre.scrollHeight;
  });
  pre.addEventListener("scroll", () => {
    const atBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 40;
    pre.dataset.pinned = atBottom ? "1" : "0";
    jump.hidden = atBottom;
  });

  const panel = el(
    "div",
    { className: "panel" },
    el("h4", { text: t("logs.title") }),
    el("p", { text: t("logs.hint"), className: "hint" }),
    el("div", { className: "log-wrap" }, pre, jump)
  );
  const hideBox = el("input", { attrs: { type: "checkbox", id: `hide-routine-${id}` } });
  hideBox.checked = true;
  const hiddenNote = el("p", { className: "hint" });

  panel.append(
    el(
      "label",
      { className: "check", attrs: { for: `hide-routine-${id}`, title: t("logs.hideRoutineHint") } },
      hideBox,
      el("span", { text: t("logs.hideRoutine") })
    ),
    hiddenNote
  );
  openPanel(card, "logs", panel);

  const { lines } = await api(`/api/instances/${id}/logs`);
  if (card.open !== "logs") return;

  /**
   * Fill the view from the buffered lines, honouring the filter.
   * @param {Array<{ts: string, line: string}>} entries Buffered log lines.
   */
  const render = (entries) => {
    const visible = hideBox.checked ? hideRoutine(entries) : entries;
    pre.textContent = visible.length
      ? visible.map((entry) => `${entry.ts}  ${entry.line}`).join("\n")
      : t("logs.empty");
    pre.dataset.count = String(visible.length);
    const hidden = entries.length - visible.length;
    hiddenNote.textContent = hidden ? t("logs.hidden", { n: hidden }) : "";
    pre.scrollTop = pre.scrollHeight;
    // A fresh filter per fill, so the live stream applies the same rule from here on.
    // A held "Processing:" line shows after a short wait if no verdict follows (client hung or
    // stopped); only while this filter is still the view's, a refill or toggle replaces it.
    if (hideBox.checked) {
      const filter = routineLineFilter({
        release: (entry) => {
          if (liveFilters.get(pre) === filter) appendLive(pre, [entry]);
        },
      });
      liveFilters.set(pre, filter);
    } else liveFilters.delete(pre);
  };

  hideBox.addEventListener("change", () => render(lines));
  render(lines);
}

/**
 * Format "now" the way the server timestamps buffered log lines
 * ("YYYY-MM-DD HH:MM:SS"), so live lines line up with fetched ones.
 * @returns {string} Local timestamp.
 */
function logTimestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  );
}

/**
 * Append a live log line to an open log view; called from the event stream.
 * Keeps the view bounded and only auto-scrolls while the user is pinned to
 * the bottom. The SSE payload carries no timestamp, so the arrival time is
 * used; that keeps the column aligned with the buffered lines.
 * @param {{id: string, line: string}} payload SSE payload.
 */
function appendLogLine(payload) {
  const pre = document.querySelector(`pre.log-view[data-instance="${CSS.escape(payload.id)}"]`);
  if (!pre) return;
  // The same rule as the initial fill, so what arrives afterwards matches what
  // is already on screen. The filter may hold a line back, or release two.
  const filter = liveFilters.get(pre);
  appendLive(pre, filter ? filter(payload) : [payload]);
}

/**
 * Append live entries to a log view and follow them while the user is pinned
 * to the bottom. A view closed meanwhile is left alone.
 * @param {HTMLElement} pre The log view.
 * @param {Array<{ts?: string, line: string}>} entries Entries to append.
 */
function appendLive(pre, entries) {
  if (!pre.isConnected) return;
  for (const entry of entries) appendLogEntry(pre, entry);
  if (pre.dataset.pinned === "1") pre.scrollTop = pre.scrollHeight;
}

/**
 * Append one line to a log view, keeping it bounded.
 * @param {HTMLElement} pre The log view.
 * @param {{ts?: string, line: string}} entry The line and its stamp.
 */
function appendLogEntry(pre, entry) {
  const count = Number(pre.dataset.count || "0");
  // The station stamps each line in the container's timezone, the same stamp
  // the buffered log carries, so live and fetched lines line up. The local
  // fallback only matters if an older station omits it.
  const line = `${entry.ts || logTimestamp()}  ${entry.line.trimEnd()}`;
  if (count === 0) {
    pre.textContent = line; // replaces the "no lines yet" placeholder
  } else {
    pre.append(document.createTextNode(`\n${line}`));
  }
  let next = count + 1;
  if (next > LOG_KEEP + 500) {
    // Trim in chunks instead of on every line: splitting a large string per
    // event would be the expensive way to keep a cap.
    pre.textContent = pre.textContent.split("\n").slice(-LOG_KEEP).join("\n");
    next = LOG_KEEP;
  }
  pre.dataset.count = String(next);
}

// --- Folders (sync_list) panel ----------------------------------------------

/**
 * Open the folder selection editor of an instance, with the rule syntax
 * explained right next to the editor and an explicit resync warning.
 * @param {object} card Card handle.
 * @param {string} id Instance id.
 */
async function openFoldersPanel(card, id, opts = {}) {
  // Reopened by the discovery event rather than by a click: clearing the marker
  // first stops the toggle from treating this as "close it again", so the
  // freshly available list simply appears.
  if (opts.reopen) card.open = null;
  const name = model.get(id)?.name || id;
  const panel = el("div", { className: "panel" });
  panel.append(el("h4", { text: t("folders.title") }));

  const rules = el("ul", { className: "rule-list" });
  for (const key of ["folders.rule1", "folders.rule2", "folders.rule3", "folders.rule4"]) {
    rules.append(el("li", { text: t(key) }));
  }
  panel.append(rules);
  panel.append(
    el(
      "div",
      { className: "example" },
      el("span", { text: t("folders.example"), className: "hint" }),
      // The example is static text authored here, shown verbatim.
      el("pre", { text: "!/Documents/temp*\n/Documents/\n/Pictures/Camera Roll/*" })
    )
  );

  const textarea = el("textarea", {
    attrs: { rows: "8", spellcheck: "false", "aria-label": t("folders.editorLabel", { name }) },
  });

  // The picker writes into this same textarea rather than keeping a selection
  // of its own: the rules stay the single source of truth, so a hand-written
  // rule is never silently overwritten by a checkbox.
  // Mounted but not filled yet: the picker reads the rules to decide which
  // boxes are ticked, and the editor is filled from the API further down. Doing
  // both at once produced a picker with everything unticked next to an editor
  // that plainly listed the selected folders.
  const picker = buildFolderPicker(id, textarea, { defer: true });
  panel.append(picker, textarea);
  panel.append(
    el("p", { text: t("folders.warn"), className: "warn" }),
    el("p", { text: t("folders.warnRemoval"), className: "warn" })
  );

  const msg = el("p", { className: "msg", attrs: { hidden: "" } });
  const out = el("pre", { className: "output", attrs: { hidden: "", tabindex: "0" } });

  const save = actionButton(t("folders.save"), "primary", async () => {
    clearMsg(msg);
    const res = await api(`/api/instances/${id}/synclist`, {
      method: "PUT",
      body: { text: textarea.value },
    });
    setMsg(msg, "ok", res.resyncTriggered ? t("folders.savedResync") : t("folders.savedIdle"));
    scheduleRefresh();
  });
  const dryRun = actionButton(t("folders.dryRun"), "", async () => {
    clearMsg(msg);
    out.textContent = t("tools.running");
    out.hidden = false;
    const res = await api(`/api/instances/${id}/dry-run`, { method: "POST" });
    out.textContent = res.text || t("tools.noOutput");
  });
  dryRun.title = t("folders.dryRunHint");

  panel.append(el("div", { className: "form-actions" }, save, dryRun), msg, out);
  openPanel(card, "folders", panel);

  const current = await api(`/api/instances/${id}/synclist`);
  if (card.open !== "folders") return;
  textarea.value = current.text;
  // Only now: the picker ticks its boxes by reading these rules, so loading it
  // any earlier showed everything unticked next to an editor that plainly
  // listed the selected folders.
  picker.load();
  textarea.focus();
}

// --- First-run choice -------------------------------------------------------

/**
 * The decision an account faces after its first sign-in.
 *
 * Syncing does not start until this is answered. The client has no notion of
 * "look but do not fetch" in its normal mode, so the alternative would be to
 * start and hope the user narrows the selection faster than the download
 * proceeds, which on a large account they cannot.
 *
 * @param {HTMLElement} card Instance card.
 * @param {object} instance Instance as returned by the API.
 * @returns {HTMLElement} The choice block.
 */
function buildSetupChoice(card, instance) {
  const box = el("div", { className: "setup-choice" });
  box.append(
    el("strong", { text: t("setup.needed") }),
    el("p", { text: t("setup.needsHint"), className: "hint" })
  );

  const actions = el("div", { className: "form-actions" });

  if (instance.discovering) {
    actions.append(el("p", { text: t("setup.discovering"), className: "hint" }));
  } else if (instance.foldersKnown) {
    // The list exists now, so the next step is picking from it rather than
    // looking again. Showing the same three options as before would leave the
    // user guessing what, if anything, changed.
    const choose = actionButton(t("setup.chooseFolders"), "primary", () =>
      openFoldersPanel(card, instance.id, { reopen: true })
    );
    const takeAll = actionButton(t("setup.syncAll"), "", async () => {
      // This button IS the acceptance, so it carries it.
      await api(`/api/instances/${instance.id}/start`, {
        method: "POST",
        body: { acceptFullSync: true },
      });
      scheduleRefresh();
    });
    actions.append(choose, takeAll);
    box.append(el("p", { text: t("setup.discoverThen"), className: "hint" }));
  } else {
    const discover = actionButton(t("setup.discover"), "primary", async () => {
      await api(`/api/instances/${instance.id}/discover`, { method: "POST" });
      // The run reports progress through the account log, so open it: a silent
      // wait of several minutes reads as a hung application.
      openLogPanel(card, instance.id);
      scheduleRefresh();
    });
    const syncAll = actionButton(t("setup.syncAll"), "", async () => {
      await api(`/api/instances/${instance.id}/start`, {
        method: "POST",
        body: { acceptFullSync: true },
      });
      scheduleRefresh();
    });
    // No third "choose folders" button: the selection is not an alternative to
    // looking first, it is the step after it. Offering it here opened an editor
    // whose list does not exist yet.
    actions.append(discover, syncAll);
  }

  box.append(actions);
  // Each option explained next to itself, rather than one line under both.
  if (!instance.discovering) {
    box.append(
      el("p", { text: t("setup.discoverHint"), className: "hint" }),
      el("p", { text: t("setup.syncAllHint"), className: "hint" })
    );
  }
  return box;
}

// --- Folder picker ----------------------------------------------------------

/**
 * Read the rule lines out of the editor.
 * @param {HTMLTextAreaElement} textarea The rules editor.
 * @returns {string[]} Trimmed, non-empty lines.
 */
function ruleLines(textarea) {
  return textarea.value.split("\n").map((line) => line.trim()).filter(Boolean);
}

/**
 * Whether a folder path is currently selected by a plain inclusion rule.
 *
 * Only the exact rule this picker writes counts as "ticked". Anything more
 * elaborate (a wildcard, an exclusion, a rule without a leading slash) is left
 * to the editor, because guessing what a hand-written pattern covers would
 * eventually guess wrong and silently drop folders from the selection.
 *
 * @param {HTMLTextAreaElement} textarea The rules editor.
 * @param {string} path Folder path such as "/Documents".
 * @returns {boolean} True when the exact rule is present.
 */
function hasFolderRule(textarea, path) {
  return ruleLines(textarea).includes(`${path}/`);
}

/**
 * Add or remove the inclusion rule for one folder.
 * @param {HTMLTextAreaElement} textarea The rules editor.
 * @param {string} path Folder path.
 * @param {boolean} selected Whether the folder should be included.
 * @returns {void}
 */
function setFolderRule(textarea, path, selected) {
  const rule = `${path}/`;
  const lines = ruleLines(textarea);
  const next = selected
    ? (lines.includes(rule) ? lines : [...lines, rule])
    : lines.filter((line) => line !== rule);
  textarea.value = next.join("\n");
}

/**
 * Build one level of the folder tree.
 * @param {Array<object>} nodes Folder nodes at this level.
 * @param {HTMLTextAreaElement} textarea The rules editor.
 * @returns {HTMLElement} A list element for this level.
 */
function buildFolderLevel(nodes, textarea) {
  const list = el("ul", { className: "folder-list" });
  for (const node of nodes) {
    const item = el("li");
    const box = el("input", { attrs: { type: "checkbox" } });
    box.checked = hasFolderRule(textarea, node.path);
    box.addEventListener("change", () => setFolderRule(textarea, node.path, box.checked));

    const label = el("label", { className: "folder-row" }, box, el("span", { text: node.name }));
    // Exists here but not online: worth flagging, because an unticked one is a
    // folder whose only copy is on this server.
    if (node.localOnly) {
      label.append(
        el("span", {
          text: t("picker.localOnly"),
          className: box.checked ? "chip local" : "chip local warn",
          attrs: { title: t("picker.localOnlyTitle") },
        })
      );
    }
    item.append(label);

    if (node.children.length) {
      // Nested folders live in a details element, so a deep account does not
      // arrive as a wall of checkboxes.
      const sub = el("details");
      sub.append(el("summary", { text: t("picker.expand") }), buildFolderLevel(node.children, textarea));
      item.append(sub);
    }
    list.append(item);
  }
  return list;
}

/**
 * Build the folder picker for an account.
 *
 * The list can be unavailable for ordinary reasons (no sync yet, client busy),
 * so every outcome renders an explanation rather than an empty box, and the
 * rules editor underneath always remains usable.
 *
 * @param {string} id Instance id.
 * @param {HTMLTextAreaElement} textarea The rules editor this picker feeds.
 * @returns {HTMLElement} The picker element.
 */
function buildFolderPicker(id, textarea, opts = {}) {
  const wrap = el("div", { className: "folder-picker" });
  const head = el("div", { className: "section-head" });
  head.append(el("h4", { text: t("picker.title") }));
  const reload = el("button", { text: t("picker.reload"), className: "slim", attrs: { type: "button" } });
  head.append(reload);
  const body = el("div");
  wrap.append(head, el("p", { text: t("picker.hint"), className: "hint" }), body);

  /** Fetch the tree and render whichever outcome comes back. */
  const load = async () => {
    reload.disabled = true;
    body.replaceChildren(el("p", { text: t("tools.running"), className: "hint" }));
    try {
      const res = await api(`/api/instances/${id}/folders`);
      if (!res.available) {
        const reasons = {
          "not-synced-yet": "picker.notSynced",
          "database-busy": "picker.busy",
          unreadable: "picker.unreadable",
        };
        body.replaceChildren(
          el("p", { text: t(reasons[res.reason] || "picker.unreadable"), className: "hint" })
        );
        return;
      }
      if (res.discovering) {
        body.replaceChildren(el("p", { text: t("picker.discovering"), className: "hint" }));
        return;
      }
      if (!res.folders.length) {
        // A readable but empty list is not the same as an error, and silently
        // rendering nothing leaves the user staring at a blank box.
        body.replaceChildren(el("p", { text: t("picker.empty"), className: "hint" }));
        return;
      }
      // Counted before rendering: a folder that exists only here and is not
      // selected has no copy anywhere, and that deserves a sentence rather than
      // a subtle chip somewhere in a long list.
      const unprotected = [];
      const scan = (nodes) => {
        for (const node of nodes) {
          if (node.localOnly && !hasFolderRule(textarea, node.path)) unprotected.push(node.path);
          scan(node.children);
        }
      };
      scan(res.folders);

      const parts = [buildFolderLevel(res.folders, textarea)];
      if (unprotected.length) {
        parts.unshift(
          el("p", { text: t("picker.unprotected", { n: unprotected.length }), className: "msg warn-note" })
        );
      }
      // Say which source answered: a list of local directories cannot show
      // folders that were never synced, and the user has to know that to trust
      // what is missing from it.
      if (res.source === "local-files") {
        parts.unshift(el("p", { text: t("picker.sourceLocal"), className: "hint" }));
      }
      if (res.truncated) parts.push(el("p", { text: t("picker.truncated"), className: "hint" }));
      body.replaceChildren(...parts);
    } catch (err) {
      body.replaceChildren(el("p", { text: describeError(err), className: "msg err" }));
    } finally {
      reload.disabled = false;
    }
  };

  // Exposed so the caller can start the load once the rules are in the editor.
  wrap.load = load;

  reload.addEventListener("click", async () => {
    const account = model.get(id);
    // Re-reading the stored list would only show the same snapshot again: a
    // folder created in OneDrive after the last fetch cannot be in it. So the
    // list is read from Microsoft again, also while the account is running: its
    // item cache only knows the folders the selection already includes, so it
    // cannot show what could be added. Reading from Graph leaves the account
    // running; only the dry-run fallback pauses it, and it resumes by itself.
    if (account && !account.discovering) {
      reload.disabled = true;
      body.replaceChildren(el("p", { text: t("picker.discovering"), className: "hint" }));
      try {
        await api(`/api/instances/${id}/discover`, { method: "POST" });
        scheduleRefresh();
      } catch (err) {
        body.replaceChildren(el("p", { text: describeError(err), className: "msg err" }));
        reload.disabled = false;
      }
      return;
    }
    load();
  });
  if (!opts.defer) load();
  return wrap;
}

// --- Tools panel ------------------------------------------------------------

/**
 * Open the tools panel: read-only diagnostics, maintenance switches and the
 * destructive actions, in that order, so the dangerous things sit visibly
 * apart at the bottom.
 * @param {object} card Card handle.
 * @param {string} id Instance id.
 */
/** Bounds of the sync interval, in minutes, matching what the API accepts. */
const INTERVAL_MIN_MINUTES = 5;
const INTERVAL_MAX_MINUTES = 1440;

/**
 * Build the per-account sync interval control.
 *
 * The API stores seconds, because that is what the sync client's config
 * expects, but minutes are what an operator thinks in, so the conversion
 * happens here rather than in the user's head.
 *
 * @param {string} id Instance id.
 * @param {object|undefined} instance Instance as last seen from the API.
 * @returns {HTMLElement} The control, ready to append.
 */
function buildIntervalControl(id, instance) {
  const wrap = el("div", { className: "interval" });
  const inputId = `interval-${id}`;
  const seconds = Number(instance?.options?.monitorInterval) || 300;

  const input = el("input", {
    attrs: {
      type: "number",
      id: inputId,
      min: String(INTERVAL_MIN_MINUTES),
      max: String(INTERVAL_MAX_MINUTES),
      step: "1",
      inputmode: "numeric",
    },
  });
  input.value = String(Math.round(seconds / 60));

  const save = actionButton(t("tools.intervalSave"), "", async () => {
    const minutes = Number(input.value);
    // Checked here as well as server side, so a typo gets an immediate answer
    // instead of a round trip that ends in a generic validation error.
    if (!Number.isInteger(minutes) || minutes < INTERVAL_MIN_MINUTES || minutes > INTERVAL_MAX_MINUTES) {
      toast("err", t("tools.intervalInvalid"));
      return;
    }
    await api(`/api/instances/${id}`, {
      method: "PATCH",
      body: { options: { monitorInterval: minutes * 60 } },
    });
    // A running account is restarted by the API so the client picks the new
    // value up; without that the UI would show a setting that is not in effect.
    toast("ok", t("tools.intervalSaved", { minutes }));
    scheduleRefresh();
  });

  wrap.append(
    el("label", { text: t("tools.interval"), attrs: { for: inputId } }),
    el("div", { className: "form-actions" }, input, el("span", { text: t("tools.intervalUnit") }), save),
    el("p", { text: t("tools.intervalHint"), className: "hint" })
  );
  return wrap;
}

function openToolsPanel(card, id) {
  const instance = model.get(id);
  const panel = el("div", { className: "panel" });

  // Diagnostics: each button runs one read-only client query into a shared
  // output area, labelled with what produced it.
  panel.append(
    el("h4", { text: t("tools.diagnostics") }),
    el("p", { text: t("tools.diagnosticsHint"), className: "hint" })
  );
  const caption = el("p", { className: "output-caption", attrs: { hidden: "" } });
  const out = el("pre", { className: "output", attrs: { hidden: "", tabindex: "0" } });
  const linkSlot = el("p", { className: "output-caption", attrs: { hidden: "" } });

  /**
   * Build one diagnostics button.
   * @param {string} labelKey String key for the label.
   * @param {string} path API path suffix.
   * @param {{method?: string, link?: boolean}} [opts] `link` renders a detected
   *   URL in the output as a clickable anchor (used for the consent URL).
   */
  const diag = (labelKey, path, opts = {}) =>
    actionButton(t(labelKey), "", async () => {
      caption.textContent = t(labelKey);
      caption.hidden = false;
      linkSlot.hidden = true;
      linkSlot.replaceChildren();
      out.textContent = t("tools.running");
      out.hidden = false;
      const res = await api(`/api/instances/${id}/${path}`, { method: opts.method || "GET" });
      out.textContent = res.text || t("tools.noOutput");
      if (opts.link) {
        // The consent URL comes back embedded in client output; offering it as
        // a link (an anchor property set at runtime, never markup) saves the
        // user a manual copy step.
        const match = (res.text || "").match(/https:\/\/\S+/);
        if (match) {
          linkSlot.append(
            el("span", { text: t("tools.consentHint"), className: "hint" }),
            el("a", { text: match[0], attrs: { href: match[0], target: "_blank", rel: "noopener noreferrer" } })
          );
          linkSlot.hidden = false;
        }
      }
    });

  const diagRow = el(
    "div",
    { className: "form-actions" },
    diag("tools.status", "status"),
    diag("tools.quota", "quota"),
    diag("tools.config", "config"),
    diag("tools.consent", "admin-consent-url", { link: true })
  );
  panel.append(diagRow, caption, out, linkSlot);

  // Maintenance.
  panel.append(el("h4", { text: t("tools.maintenance") }));
  const autoStart = el("input", { attrs: { type: "checkbox", id: `autostart-${id}` } });
  autoStart.checked = Boolean(instance?.autoStart);
  autoStart.addEventListener("change", async () => {
    autoStart.disabled = true;
    try {
      await api(`/api/instances/${id}`, { method: "PATCH", body: { autoStart: autoStart.checked } });
      toast("ok", t("tools.autoStartSaved"));
      scheduleRefresh();
    } catch (err) {
      autoStart.checked = !autoStart.checked; // revert the optimistic flip
      toast("err", describeError(err));
    } finally {
      autoStart.disabled = false;
    }
  });
  panel.append(
    el(
      "label",
      { className: "check", attrs: { for: `autostart-${id}` } },
      autoStart,
      el("span", { text: t("tools.autoStart") })
    )
  );
  panel.append(buildIntervalControl(id, instance));

  const resync = actionButton(t("tools.resync"), "", async () => {
    await api(`/api/instances/${id}/restart`, { method: "POST", body: { resync: true } });
    scheduleRefresh();
  });
  resync.title = t("tools.resyncHint");
  if (!instance?.authenticated) resync.disabled = true;
  panel.append(
    el("div", { className: "form-actions" }, resync),
    el("p", { text: t("tools.resyncHint"), className: "hint" })
  );

  // Changes files on disk, so it asks first.
  const repairModes = actionButton(t("tools.repairModes"), "", async () => {
    if (!window.confirm(t("tools.repairModesConfirm"))) return;
    toast("info", t("tools.repairModesRunning"));
    const res = await api(`/api/instances/${id}/repair-permissions`, { method: "POST" });
    const parts = [];
    if (res.files + res.folders > 0) {
      parts.push(
        t("tools.repairModesDone", {
          files: res.files === 1 ? t("tools.fileOne") : t("tools.fileMany", { n: res.files }),
          folders: res.folders === 1 ? t("tools.folderOne") : t("tools.folderMany", { n: res.folders }),
          fileMode: res.fileMode,
          folderMode: res.folderMode,
        })
      );
    } else if (res.failed === 0) {
      parts.push(t("tools.repairModesNothing"));
    }
    if (res.failed > 0) {
      const failed = res.failed === 1 ? t("tools.entryOne") : t("tools.entryMany", { n: res.failed });
      parts.push(t("tools.repairModesFailed", { failed }));
    }
    toast(res.failed > 0 ? "err" : "ok", parts.join(" "));
  });
  panel.append(
    el("div", { className: "form-actions" }, repairModes),
    el("p", { text: t("tools.repairModesHint"), className: "hint" })
  );

  // Danger zone.
  panel.append(el("h4", { text: t("tools.danger"), className: "danger-title" }));
  const dangerRow = el("div", { className: "form-actions" });
  const confirmSlot = el("div");

  const signOut = actionButton(t("tools.signOut"), "danger", async () => {
    const name = model.get(id)?.name || id;
    // window.confirm with precise wording: signing out is recoverable, so the
    // in-page confirmation is reserved for deletion below.
    if (!window.confirm(t("tools.signOutConfirm", { name }))) return;
    await api(`/api/instances/${id}/signout`, { method: "POST" });
    toast("ok", t("tools.signedOut", { name }));
    await refreshInstances();
    // The panel outlives the refresh; close it so the summary's "Sign in"
    // becomes the obvious next step.
    closePanel(card);
  });
  if (!instance?.authenticated) signOut.disabled = true;

  const del = el("button", { text: t("tools.delete"), className: "danger", attrs: { type: "button" } });
  del.addEventListener("click", () => buildDeleteConfirm(confirmSlot, card, id));

  dangerRow.append(signOut, del);
  panel.append(dangerRow, confirmSlot);
  openPanel(card, "tools", panel);
}

/**
 * In-page delete confirmation with an explicit, separate opt-in for deleting
 * the synced files. The confirm button renames itself when files are included
 * so the user reads what they are about to do.
 * @param {HTMLElement} slot Where to render the confirmation.
 * @param {object} card Card handle.
 * @param {string} id Instance id.
 */
function buildDeleteConfirm(slot, card, id) {
  const instance = model.get(id);
  const name = instance?.name || id;
  slot.replaceChildren();

  const check = el("input", { attrs: { type: "checkbox", id: `delete-data-${id}` } });
  const confirm = el("button", {
    text: t("tools.deleteConfirm"),
    className: "danger solid",
    attrs: { type: "button" },
  });
  check.addEventListener("change", () => {
    confirm.textContent = check.checked ? t("tools.deleteConfirmWithData") : t("tools.deleteConfirm");
  });
  confirm.addEventListener("click", async () => {
    confirm.disabled = true;
    try {
      await api(`/api/instances/${id}?deleteData=${check.checked ? "true" : "false"}`, {
        method: "DELETE",
      });
      toast("ok", t("tools.deleted", { name }));
      await refreshInstances(); // removes the card entirely
    } catch (err) {
      toast("err", describeError(err));
      confirm.disabled = false;
    }
  });
  const cancel = el("button", { text: t("common.cancel"), attrs: { type: "button" } });
  cancel.addEventListener("click", () => slot.replaceChildren());

  slot.append(
    el(
      "div",
      { className: "confirm" },
      el("p", { text: t("tools.deleteTitle", { name }), className: "confirm-title" }),
      el("p", { text: t("tools.deleteText"), className: "hint" }),
      el(
        "label",
        { className: "check", attrs: { for: `delete-data-${id}` } },
        check,
        el("span", { text: t("tools.deleteData", { path: instance?.dataPath || "" }) })
      ),
      el("div", { className: "form-actions" }, confirm, cancel)
    )
  );
  // Focus lands on Cancel, not on the destructive button: a stray Enter right
  // after opening the confirmation must not delete anything.
  cancel.focus();
}

// --- Add-account form and SharePoint lookup ---------------------------------

/**
 * Open or close the add-account card.
 * @param {boolean} open Whether to show the form.
 */
function setAddFormOpen(open) {
  $("add-card").hidden = !open;
  $("add-toggle").setAttribute("aria-expanded", String(open));
  if (open) $("add-name").focus();
}

/** Wire up the add-account form, including the embedded SharePoint lookup. */
function initAddForm() {
  $("add-toggle").addEventListener("click", () => setAddFormOpen($("add-card").hidden));
  $("empty-add").addEventListener("click", () => setAddFormOpen(true));
  $("add-cancel").addEventListener("click", () => setAddFormOpen(false));

  $("add-type").addEventListener("change", (event) => {
    $("add-sharepoint").hidden = event.target.value !== "sharepoint";
  });

  // Enter inside the lookup's site field should look up, not submit the form.
  $("lookup-site").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      $("lookup-run").click();
    }
  });
  $("lookup-run").addEventListener("click", runSharePointLookup);

  $("add-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const msg = $("add-msg");
    clearMsg(msg);
    const body = { name: $("add-name").value.trim(), type: $("add-type").value };
    if (body.type === "sharepoint") body.driveId = $("add-drive-id").value.trim();
    const submit = event.target.querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      const created = await api("/api/instances", { method: "POST", body });
      $("add-name").value = "";
      $("add-drive-id").value = "";
      setAddFormOpen(false);
      toast("ok", t("add.created"));
      await refreshInstances();
      // Guide straight into the next step: scroll to the new card and open
      // its sign-in flow, because a created-but-unsigned account does nothing.
      const card = cards.get(created.id);
      if (card) {
        card.root.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "center" });
        await openSignInPanel(card, created.id);
      }
    } catch (err) {
      setMsg(msg, "err", describeError(err));
    } finally {
      submit.disabled = false;
    }
  });
}

/**
 * Fill the lookup source dropdown with signed-in accounts, preserving the
 * current selection across refreshes.
 * @param {object[]} list Instances from the API.
 */
function fillLookupSources(list) {
  const select = $("lookup-source");
  const previous = select.value;
  select.replaceChildren();
  const usable = list.filter((instance) => instance.authenticated);
  if (!usable.length) {
    select.append(el("option", { text: t("lookup.none"), attrs: { value: "" } }));
    select.disabled = true;
    return;
  }
  select.disabled = false;
  for (const instance of usable) {
    select.append(
      el("option", {
        text: `${instance.name} (${t(`type.${instance.type}`)})`,
        attrs: { value: instance.id },
      })
    );
  }
  if (usable.some((instance) => instance.id === previous)) select.value = previous;
}

/** Run the SharePoint site lookup and render clickable drive-ID results. */
async function runSharePointLookup() {
  const msg = $("lookup-msg");
  const results = $("lookup-results");
  const raw = $("lookup-raw");
  clearMsg(msg);
  results.replaceChildren();
  raw.hidden = true;

  const instanceId = $("lookup-source").value;
  if (!instanceId) {
    setMsg(msg, "err", t("lookup.none"));
    return;
  }
  const button = $("lookup-run");
  button.disabled = true;
  try {
    const res = await api("/api/sharepoint/lookup", {
      method: "POST",
      body: { instanceId, site: $("lookup-site").value.trim() },
    });
    const entered = $("lookup-site").value.trim();
    // The client searches by site name, so a pasted library address is cut down
    // to one. Saying which name was used turns an empty result from a puzzle
    // into something the user can correct.
    const usedSite = res.site && res.site !== entered ? ` ${t("lookup.usedSite", { site: res.site })}` : "";

    if (res.libraries?.length) {
      const n = res.libraries.length;
      const found = n === 1 ? t("lookup.foundOne") : t("lookup.foundMany", { n });
      setMsg(msg, "ok", found + usedSite);
      for (const lib of res.libraries) {
        // One button per library: clicking copies its drive ID into the form.
        const use = el("button", { className: "lookup-result", attrs: { type: "button" } });
        use.append(
          el("span", { text: lib.name || "(unnamed)", className: "lookup-name" }),
          el("code", { text: lib.driveId })
        );
        use.addEventListener("click", () => {
          $("add-drive-id").value = lib.driveId;
          toast("ok", t("lookup.filled"));
        });
        results.append(use);
      }
    } else {
      // Which run produced this output decides what the user can do about it,
      // and the client's own wording says nothing about that.
      const explain = {
        "no-token": t("lookup.attemptNoToken"),
        "isolated-still-refused": t("lookup.attemptStillRefused"),
      }[res.attempt];
      setMsg(msg, explain ? "err" : "info", (explain || t("lookup.raw")) + usedSite);
      raw.textContent = res.text || t("tools.noOutput");
      raw.hidden = false;
    }
  } catch (err) {
    setMsg(msg, "err", describeError(err));
  } finally {
    button.disabled = false;
  }
}

// --- Authentication and session forms ---------------------------------------

/** Wire up the first-run, login and password-change forms. */
function initAuthForms() {
  $("setup-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const msg = $("setup-msg");
    clearMsg(msg);
    const password = $("setup-password").value;
    if (password !== $("setup-password-repeat").value) {
      return setMsg(msg, "err", t("setup.mismatch"));
    }
    try {
      await api("/api/setup-password", { method: "POST", body: { password } });
      await refreshState();
    } catch (err) {
      if (err.message === "already-configured") return refreshState();
      setMsg(msg, "err", err.message === "invalid-length" ? t("setup.tooShort") : describeError(err));
    }
  });

  $("login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const msg = $("login-msg");
    clearMsg(msg);
    try {
      await api("/api/login", { method: "POST", body: { password: $("login-password").value } });
      $("login-password").value = "";
      await refreshState();
    } catch {
      setMsg(msg, "err", t("login.wrongPassword"));
    }
  });

  $("pw-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const msg = $("pw-msg");
    clearMsg(msg);
    if ($("pw-new").value !== $("pw-repeat").value) {
      return setMsg(msg, "err", t("setup.mismatch"));
    }
    try {
      await api("/api/change-password", {
        method: "POST",
        body: { currentPassword: $("pw-current").value, newPassword: $("pw-new").value },
      });
      event.target.reset();
      $("pw-details").open = false;
      toast("ok", t("session.changed"));
    } catch (err) {
      if (err.status === 401) return setMsg(msg, "err", t("login.wrongPassword"));
      setMsg(msg, "err", err.message === "invalid-length" ? t("setup.tooShort") : describeError(err));
    }
  });

  $("logout").addEventListener("click", async () => {
    await api("/api/logout", { method: "POST" }).catch(() => {});
    await refreshState();
  });
}

// --- Live updates -----------------------------------------------------------

/** @type {EventSource|null} */
let eventSource = null;

/** How often the cards are refreshed without an event. */
const PERIODIC_REFRESH_MS = 30_000;

/** @type {ReturnType<typeof setInterval>|null} */
let periodicRefresh = null;

/**
 * Subscribe to server-sent events: log lines feed open log panels, state
 * changes trigger a (debounced) summary refresh. Started when the main view
 * shows and stopped when it hides, so an unauthenticated page does not sit in
 * a 401 retry loop.
 */
function startEventStream() {
  if (eventSource) return;
  eventSource = new EventSource("/api/events");
  const live = $("live");
  live.hidden = false;
  setLiveState(false);

  eventSource.addEventListener("open", () => setLiveState(true));
  eventSource.addEventListener("error", () => setLiveState(false)); // EventSource reconnects on its own
  eventSource.addEventListener("log", (event) => appendLogLine(JSON.parse(event.data)));
  eventSource.addEventListener("state", () => scheduleRefresh());
  // The client's status file changes with every sync cycle, which raises no
  // event here, and the uptime on the pill keeps counting as well.
  periodicRefresh = setInterval(scheduleRefresh, PERIODIC_REFRESH_MS);

  // A finished discovery is what fills the folder list. Without reacting to it,
  // the panel keeps saying "no list yet" until someone thinks to press reload.
  eventSource.addEventListener("discovery", (event) => {
    const payload = JSON.parse(event.data);
    if (payload.running) return;
    const card = cards.get(payload.id);
    if (card?.open === "folders") openFoldersPanel(card, payload.id, { reopen: true });
    scheduleRefresh();
  });
}

/** Tear down the event stream and hide the live indicator. */
function stopEventStream() {
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }
  clearInterval(periodicRefresh);
  periodicRefresh = null;
  $("live").hidden = true;
}

/**
 * Update the connection indicator in the header.
 * @param {boolean} connected Whether the stream is currently open.
 */
function setLiveState(connected) {
  $("live").classList.toggle("ok", connected);
  $("live-label").textContent = connected ? t("app.live") : t("app.reconnecting");
}

// --- Boot -------------------------------------------------------------------

applyStaticStrings();
initAuthForms();
initAddForm();
refreshState().catch((err) => {
  document.body.append(
    el("p", { text: t("app.unreachable", { error: err.message }), className: "boot-error" })
  );
});
