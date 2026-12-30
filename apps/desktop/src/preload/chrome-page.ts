// Chrome's own page objects for the built-in browser (docs/desktop-browser-control.md §8).
// Google Chrome gives every page `chrome.app`, `chrome.csi` and `chrome.loadTimes`; Electron does not.
// Google sign-in rejects a browser without them ("This browser or app may not be secure").
// They hold no data and give the page no access to Hermes App. Added before the page's own scripts run.
import { contextBridge } from 'electron';

/** Runs in the page's own world, so it must not use anything from this module's scope. */
function addChromePageObjects(): void {
  const page = window as unknown as { chrome?: Record<string, unknown> };
  const chrome = page.chrome && typeof page.chrome === 'object' ? page.chrome : {};
  const timing = () => performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  const seconds = (offset: number | undefined) => (performance.timeOrigin + (offset ?? 0)) / 1000;
  if (!chrome.app) chrome.app = {
    isInstalled: false,
    InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
    RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
    getDetails: () => null,
    getIsInstalled: () => false,
    installState: (callback?: (state: string) => void) => { if (typeof callback === 'function') setTimeout(() => callback('not_installed'), 0); },
    runningState: () => 'cannot_run',
  };
  if (!chrome.csi) chrome.csi = () => {
    const entry = timing();
    return { startE: Math.round(performance.timeOrigin), onloadT: Math.round(performance.timeOrigin + (entry?.domContentLoadedEventEnd ?? 0)), pageT: performance.now(), tran: 15 };
  };
  if (!chrome.loadTimes) chrome.loadTimes = () => {
    const entry = timing(), paint = performance.getEntriesByName('first-paint')[0];
    const protocol = entry?.nextHopProtocol ?? '';
    return {
      requestTime: seconds(entry?.requestStart), startLoadTime: seconds(entry?.startTime), commitLoadTime: seconds(entry?.responseStart),
      finishDocumentLoadTime: seconds(entry?.domContentLoadedEventEnd), finishLoadTime: seconds(entry?.loadEventEnd),
      firstPaintTime: seconds(paint?.startTime), firstPaintAfterLoadTime: 0, navigationType: entry?.type === 'reload' ? 'Reload' : entry?.type === 'back_forward' ? 'BackForward' : 'Other',
      wasFetchedViaSpdy: protocol === 'h2' || protocol === 'h3', wasNpnNegotiated: protocol === 'h2' || protocol === 'h3', npnNegotiatedProtocol: protocol || 'unknown',
      wasAlternateProtocolAvailable: false, connectionInfo: protocol || 'http/1.1',
    };
  };
  page.chrome = chrome;
}

export function installChromePageObjects(): void {
  try { contextBridge.executeInMainWorld({ func: addChromePageObjects }); } catch { /* A page without a main world (for example a PDF viewer frame). */ }
}
