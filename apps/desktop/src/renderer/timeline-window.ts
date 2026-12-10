/**
 * Desktop part of the timeline render window (docs/timeline-render-window.md).
 * Find in page searches the mounted text, so it asks every timeline of the page to mount all rows.
 */
export { INITIAL_ROWS, MORE_ROWS, earlierStart, nearTop, targetStart, windowStart, type TimelineWindow } from '../../../../packages/client/src/timelineWindow';

const allRowsListeners = new Set<() => void>();
/** Find in page calls this before it searches. */
export function showAllRows(): void { for (const listener of allRowsListeners) listener(); }
export function onShowAllRows(listener: () => void): () => void {
  allRowsListeners.add(listener);
  return () => { allRowsListeners.delete(listener); };
}
