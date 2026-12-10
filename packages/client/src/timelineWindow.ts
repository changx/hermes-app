/**
 * Render window of a Session timeline (docs/timeline-render-window.md).
 *
 * The client holds the complete history. A Session page mounts only the latest rows when it
 * opens, and mounts earlier rows in batches when the reader scrolls near the top.
 */

/** Rows mounted when a Session opens. */
export const INITIAL_ROWS = 60;
/** Rows added each time the reader comes near the top. Fewer rows make a shorter pause while scrolling. */
export const MORE_ROWS = 40;
/** Earlier rows mount when the reader is less than this many viewport heights from the top. */
export const NEAR_TOP_VIEWPORTS = 2;
/** True when the reader is near enough to the top to mount the next earlier batch. */
export const nearTop = (offset: number, viewport: number): boolean => viewport > 0 && offset < viewport * NEAR_TOP_VIEWPORTS;
/** Rows mounted above a message that a search result or source link opens. */
export const TARGET_CONTEXT_ROWS = 10;

/** The first mounted row of one Thread. `undefined`: the latest rows; `null`: all rows. */
export type TimelineWindow = Readonly<{ thread: string; id?: string | null }>;

/**
 * Index of the first mounted row. A pinned row that is gone (merged or removed) keeps the
 * previous index, so the mounted range does not jump while the reader reads earlier rows.
 */
export function windowStart<Row>(rows: readonly Row[], keyOf: (row: Row) => string, window: TimelineWindow, thread: string, previous: number): number {
  if (window.thread !== thread || window.id === undefined) return Math.max(0, rows.length - INITIAL_ROWS);
  if (window.id === null) return 0;
  const index = rows.findIndex(row => keyOf(row) === window.id);
  return index >= 0 ? index : Math.max(0, Math.min(previous, rows.length - INITIAL_ROWS));
}

/** The start that mounts the next earlier batch. */
export const earlierStart = (start: number): number => Math.max(0, start - MORE_ROWS);

/** The start that mounts a target row with some rows above it; `undefined` when it is already mounted. */
export const targetStart = (start: number, target: number): number | undefined =>
  target >= 0 && target < start ? Math.max(0, target - TARGET_CONTEXT_ROWS) : undefined;
