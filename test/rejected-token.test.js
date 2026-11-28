// A refresh token that is not empty but refused by Microsoft.
//
// The client does not ask for a sign-in in that case. It redeems the token,
// gets HTTP 400, prints a "--reauth" error and exits, so the account used to
// restart into the same refusal forever, and a sign-in from the UI waited in
// vain for an authorisation URL because the client still had a token.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, existsSync } from "node:fs";
import { bootstrap, waitFor } from "./helpers.mjs";

let env;
let instance;

before(async () => {
  env = await bootstrap();
  instance = env.instances.createInstance({ name: "Refused", type: "business" });
  writeFileSync(env.instances.refreshTokenPath(instance), "rejected-by-microsoft\n");
});

after(async () => {
  await env.authflow.cancel(instance.id).catch(() => {});
  await env.supervisor.stopAll();
  env.cleanup();
});

test("a refused token stops the account and asks for a sign-in", async () => {
  env.supervisor.start(instance);
  const flagged = await waitFor(() => env.supervisor.status(instance.id).signInRequired, 10_000);
  assert.ok(flagged, "the account is flagged");

  // Longer than the first restart delay: nothing may bring it back.
  await new Promise((resolve) => setTimeout(resolve, 6_000));
  const status = env.supervisor.status(instance.id);
  assert.equal(status.running, false);
  assert.equal(status.wantRunning, false, "no restart into the same refusal");
  assert.equal(status.failures, 0);
});

test("signing in again replaces the refused token", async () => {
  const started = await env.authflow.begin(instance);
  assert.match(started.authUrl, /^https:\/\/login\.microsoftonline\.com\//);
  assert.equal(
    existsSync(env.instances.refreshTokenPath(instance)),
    false,
    "--reauth removed the refused token before the sign-in"
  );
});
