/**
 * Floating sidebar (docs/desktop-sidebar-float.md): with the sidebar collapsed, the pointer arriving at the
 * window's left edge asks the main process to show the sidebar over the Session page. The main process then
 * reads the real pointer position and decides (SidebarFloat.edge), so a quick move or an overshoot past the
 * window's edge still counts.
 */

/** Width of the edge zone in CSS pixels. */
export const EDGE_WIDTH = 12;
/** After a request, the pointer must move this far right (or leave the page) before the next one. */
const REARM_X = 40;

type EdgeTarget = Pick<Document, 'addEventListener' | 'removeEventListener'>;

/**
 * Calls `request` once each time the pointer arrives at the left edge with no button pressed: a move into the
 * edge zone, or leaving the page through its left side (a fast move skips the zone). Returns a stop function.
 */
export function watchSidebarEdge(target: EdgeTarget, request: () => void): () => void {
  let armed = true;
  const ask = () => { armed = false; request(); };
  const move = (event: MouseEvent) => {
    if (event.clientX >= REARM_X) { armed = true; return; }
    if (armed && event.clientX <= EDGE_WIDTH && event.buttons === 0) ask();
  };
  // `mouseout` with no related target: the pointer left the page.
  const out = (event: MouseEvent) => {
    if (event.relatedTarget) return;
    if (armed && event.clientX <= EDGE_WIDTH && event.buttons === 0) ask();
    // The next arrival counts again.
    armed = true;
  };
  target.addEventListener('mousemove', move as EventListener);
  target.addEventListener('mouseout', out as EventListener);
  return () => { target.removeEventListener('mousemove', move as EventListener); target.removeEventListener('mouseout', out as EventListener); };
}
