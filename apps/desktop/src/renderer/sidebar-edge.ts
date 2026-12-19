/**
 * Floating sidebar (docs/desktop-sidebar-float.md): with the sidebar collapsed, the pointer resting at the
 * window's left edge asks the main process to show the sidebar over the Session page.
 */

/** Width of the edge zone in CSS pixels, and how long the pointer rests there before the sidebar shows. */
export const EDGE_WIDTH = 6;
export const EDGE_DELAY_MS = 100;
/** After a request, the pointer must move this far right (or leave the page) before the next one. */
const REARM_X = 40;

type EdgeTarget = Pick<Document, 'addEventListener' | 'removeEventListener'>;

/** Calls `request` once each time the pointer comes to rest at the left edge with no button pressed. Returns a stop function. */
export function watchSidebarEdge(target: EdgeTarget, request: () => void, delay = EDGE_DELAY_MS): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined, armed = true;
  const cancel = () => { if (timer !== undefined) { clearTimeout(timer); timer = undefined; } };
  const move = (event: MouseEvent) => {
    if (event.clientX > EDGE_WIDTH || event.buttons !== 0) {
      cancel(); if (event.clientX >= REARM_X) armed = true;
      return;
    }
    if (!armed || timer !== undefined) return;
    timer = setTimeout(() => { timer = undefined; armed = false; request(); }, delay);
  };
  // The pointer left the page (for example past the window's edge): no request, and the next arrival counts again.
  const leave = () => { cancel(); armed = true; };
  target.addEventListener('mousemove', move as EventListener);
  target.addEventListener('mouseleave', leave);
  return () => { cancel(); target.removeEventListener('mousemove', move as EventListener); target.removeEventListener('mouseleave', leave); };
}
