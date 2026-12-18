// Which client log lines the log view hides while "hide routine lines" is on.
//
// Kept apart from app.js so the rules can be tested without a browser. Three
// kinds of line are routine: remote items the folder selection leaves alone,
// items it confirms as included, and the client's integrity check confirming,
// item by item, that nothing changed. The check prints a "Processing: <path>" line and its verdict on the
// next line; only a pair whose verdict is "has not changed" is hidden, so a
// processed item that did change keeps both lines.

const PROCESSING = /^Processing: /;
const UNCHANGED = /^The (?:file|directory) has not changed$/;

/**
 * Whether a log line is a remote item the folder selection deliberately skips.
 *
 * These dominate every sync that uses a selection: one line per excluded item,
 * repeated on each run. Lines about local files being left behind are
 * deliberately not matched, because those are the ones that matter.
 * @param {string} line A log line.
 * @returns {boolean} True when the line is skip noise.
 */
export function isSkipNoise(line) {
  return line.includes("Skipping path - ");
}

/**
 * Whether a log line confirms that the folder selection includes an item.
 *
 * The counterpart of the skip lines, printed once per selected file and folder
 * on every scan, and just as uninformative.
 * @param {string} line A log line.
 * @returns {boolean} True when the line is an inclusion confirmation.
 */
function isIncludeNoise(line) {
  return /Including (?:file|path) - included by sync_list config: /.test(line);
}

/**
 * Whether a line is the "nothing changed" verdict of the integrity check.
 * @param {string} line A log line.
 * @returns {boolean} True for the verdict.
 */
function isUnchanged(line) {
  return UNCHANGED.test(line.trimEnd());
}

/**
 * The buffered lines without the routine ones.
 * @template {{line: string}} T
 * @param {T[]} entries Log entries in order.
 * @returns {T[]} The entries worth showing.
 */
export function hideRoutine(entries) {
  const kept = [];
  for (let i = 0; i < entries.length; i++) {
    const line = entries[i].line;
    if (isSkipNoise(line) || isIncludeNoise(line) || isUnchanged(line)) continue;
    if (PROCESSING.test(line) && i + 1 < entries.length && isUnchanged(entries[i + 1].line)) {
      i++;
      continue;
    }
    kept.push(entries[i]);
  }
  return kept;
}

/** How long the live filter waits for the verdict before it shows a held line anyway. */
export const HOLD_MS = 2000;

/**
 * The same rule for lines arriving one at a time. A "Processing:" line is held
 * back until the next line says whether it is routine, but at most `holdMs`:
 * when the client hangs on that item or stops, the next line never comes, and
 * the last operation is exactly the line worth seeing. A verdict that arrives
 * after the release is still dropped; the item then shows without it.
 * @template {{line: string}} T
 * @param {object} [options]
 * @param {(entry: T) => void} [options.release] Called with a held line once the wait is over.
 * @param {number} [options.holdMs] Longest wait for the verdict.
 * @param {{set: (fn: () => void, ms: number) => unknown, clear: (handle: unknown) => void}} [options.timers]
 *   Timer functions, replaceable in tests.
 * @returns {(entry: T) => T[]} Takes the next entry, returns what to append now.
 */
export function routineLineFilter({
  release = () => {},
  holdMs = HOLD_MS,
  timers = { set: setTimeout, clear: clearTimeout },
} = {}) {
  /** @type {T|null} */
  let held = null;
  /** @type {unknown} */
  let timer = null;
  const hold = (entry) => {
    held = entry;
    timer = timers.set(() => {
      timer = null;
      if (held !== entry) return;
      held = null;
      release(entry);
    }, holdMs);
  };
  return (entry) => {
    const out = [];
    if (held) {
      const previous = held;
      held = null;
      timers.clear(timer);
      timer = null;
      if (isUnchanged(entry.line)) return out;
      out.push(previous);
    }
    if (isSkipNoise(entry.line) || isIncludeNoise(entry.line) || isUnchanged(entry.line)) return out;
    if (PROCESSING.test(entry.line)) {
      hold(entry);
      return out;
    }
    out.push(entry);
    return out;
  };
}
