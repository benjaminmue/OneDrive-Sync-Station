// The log view's "hide routine lines" rule.
//
// The client's integrity check prints every unchanged item on two lines, a
// "Processing:" line and its verdict, which on a photo library buries the few
// lines worth reading. Only pairs whose verdict is "has not changed" may go: an
// item that did change, and local files left behind, must stay visible.

import { test } from "node:test";
import assert from "node:assert/strict";
import { hideRoutine, routineLineFilter, isSkipNoise } from "../public/logfilter.js";

const entries = (...lines) => lines.map((line, i) => ({ ts: String(i), line }));
const linesOf = (list) => list.map((e) => e.line);

test("unchanged pairs and skipped remote paths are hidden", () => {
  const shown = hideRoutine(
    entries(
      "Starting a sync with Microsoft OneDrive",
      "Processing: _Archive/18. Random Basel/20250720_233754482_iOS.jpg",
      "The file has not changed",
      "Processing: _Archive",
      "The directory has not changed",
      "Skipping path - excluded by sync_list config: ./Other",
      "Sync with Microsoft OneDrive is complete"
    )
  );
  assert.deepEqual(linesOf(shown), [
    "Starting a sync with Microsoft OneDrive",
    "Sync with Microsoft OneDrive is complete",
  ]);
});

test("an item that changed keeps both lines, and local skips stay", () => {
  const shown = hideRoutine(
    entries(
      "Processing: Scans/report.pdf",
      "The file has changed",
      "Skipping file - excluded by sync_list config: /data/a/local.txt"
    )
  );
  assert.equal(shown.length, 3);
  assert.equal(isSkipNoise("Skipping file - excluded by sync_list config: x"), false);
});

test("a Processing line at the very end is kept, its verdict is not known yet", () => {
  assert.deepEqual(linesOf(hideRoutine(entries("Processing: a.jpg"))), ["Processing: a.jpg"]);
});

test("the live filter holds a Processing line back and decides on the next one", () => {
  const filter = routineLineFilter();
  const feed = (line) => linesOf(filter({ line }));

  assert.deepEqual(feed("Processing: a.jpg"), [], "held back");
  assert.deepEqual(feed("The file has not changed"), [], "pair dropped");

  assert.deepEqual(feed("Processing: b.jpg"), []);
  assert.deepEqual(feed("Uploading new file: b.jpg ... done"), [
    "Processing: b.jpg",
    "Uploading new file: b.jpg ... done",
  ], "released with the line that decided it");

  assert.deepEqual(feed("Skipping path - excluded by sync_list config: ./x"), []);
  assert.deepEqual(feed("Sync with Microsoft OneDrive is complete"), ["Sync with Microsoft OneDrive is complete"]);
});

test("the live filter and the buffered filter agree", () => {
  const sample = entries(
    "Processing: a",
    "The directory has not changed",
    "Processing: b",
    "The file has changed",
    "Processing: c",
    "Processing: d",
    "The file has not changed",
    "done"
  );
  const filter = routineLineFilter();
  const live = sample.flatMap((e) => filter(e));
  assert.deepEqual(linesOf(live), linesOf(hideRoutine(sample)));
});

test("inclusion confirmations are routine, in both filters", () => {
  const sample = entries(
    "Including file - included by sync_list config: Photos/2026/a.jpg",
    "Including path - included by sync_list config: Photos/2026",
    "Downloading file: Photos/2026/b.jpg ... done"
  );
  assert.deepEqual(linesOf(hideRoutine(sample)), ["Downloading file: Photos/2026/b.jpg ... done"]);
  const filter = routineLineFilter();
  assert.deepEqual(linesOf(sample.flatMap((e) => filter(e))), linesOf(hideRoutine(sample)));
});

/** Timers driven by hand: `fire()` runs every pending callback, `pending()` counts them. */
function fakeTimers() {
  const due = new Map();
  let next = 0;
  return {
    set: (fn, ms) => {
      next += 1;
      due.set(next, { fn, ms });
      return next;
    },
    clear: (handle) => due.delete(handle),
    pending: () => due.size,
    lastMs: () => [...due.values()].at(-1)?.ms,
    fire: () => {
      const list = [...due.values()];
      due.clear();
      for (const { fn } of list) fn();
    },
  };
}

test("a held Processing line is released when no verdict follows (client hung or stopped)", () => {
  const timers = fakeTimers();
  const released = [];
  const filter = routineLineFilter({ release: (e) => released.push(e.line), timers });

  assert.deepEqual(linesOf(filter({ ts: "1", line: "Processing: big.mov" })), []);
  assert.equal(timers.lastMs(), 2000, "default wait 2 s");
  timers.fire();
  assert.deepEqual(released, ["Processing: big.mov"], "shown after the wait");

  assert.deepEqual(linesOf(filter({ line: "The file has not changed" })), [], "late verdict still dropped");
  assert.deepEqual(linesOf(filter({ line: "Sync with Microsoft OneDrive is complete" })), [
    "Sync with Microsoft OneDrive is complete",
  ], "nothing released twice");
});

test("a verdict in time cancels the wait, nothing is released later", () => {
  const timers = fakeTimers();
  const released = [];
  const filter = routineLineFilter({ release: (e) => released.push(e.line), timers, holdMs: 50 });

  filter({ line: "Processing: a.jpg" });
  assert.equal(timers.lastMs(), 50);
  filter({ line: "The file has not changed" });
  assert.equal(timers.pending(), 0, "timer cleared by the verdict");

  filter({ line: "Processing: b.jpg" });
  assert.deepEqual(linesOf(filter({ line: "The file has changed" })), ["Processing: b.jpg", "The file has changed"]);
  assert.equal(timers.pending(), 0);
  timers.fire();
  assert.deepEqual(released, [], "no release after the pair was decided");
});

test("the held line keeps its own timestamp when released", () => {
  const timers = fakeTimers();
  let got = null;
  const filter = routineLineFilter({ release: (e) => (got = e), timers });
  filter({ ts: "2026-12-18 21:30:00", line: "Processing: c.jpg" });
  timers.fire();
  assert.equal(got.ts, "2026-12-18 21:30:00");
});
