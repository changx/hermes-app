import type { BrowserWindow, View } from 'electron';

/**
 * Order of the main window's native views (docs/desktop-sidebar-float.md). The floating sidebar stays above the
 * page views (Session tabs, browser panes). `addChildView` without an index puts a view on top, so a page opened
 * while the sidebar floats would cover it.
 */
const overlays = new WeakSet<View>();

/** Marks a view that stays above the page views. */
export function markOverlay(view: View): void { overlays.add(view); }

/** Adds a page view to the window below the first overlay view, or on top when there is none. */
export function addPageView(window: BrowserWindow, view: View): void {
  const index = window.contentView.children.findIndex(child => overlays.has(child));
  if (index >= 0) window.contentView.addChildView(view, index); else window.contentView.addChildView(view);
}
