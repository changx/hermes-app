/**
 * Phone hold (docs/desktop-notifications.md § Phone hold): the Mac app tells each server whether the user is at
 * this computer, so the server holds phone notifications while the Mac shows its own. Pure logic; the main
 * process feeds it Electron `powerMonitor` readings.
 */
/** No keyboard or pointer input for this long: the user has left. */
export const ACTIVE_IDLE_SECONDS = 120;
/** While present, repeat the report this often (the server keeps it for 90 s). */
export const PRESENT_REPORT_SECONDS = 30;
/** How often the main process reads the idle state. */
export const PRESENCE_CHECK_SECONDS = 10;

/** `idleState` is `powerMonitor.getSystemIdleState(ACTIVE_IDLE_SECONDS)`. */
export type PresenceReading = Readonly<{ idleState: 'active' | 'idle' | 'locked' | 'unknown'; suspended: boolean }>;

export function userPresent(reading: PresenceReading): boolean {
  return !reading.suspended && reading.idleState === 'active';
}

export class PresenceReporter {
  private last?: { active: boolean; at: number };
  constructor(private readonly report: (active: boolean) => void) {}
  /** Reports on a change, and repeats `true` every PRESENT_REPORT_SECONDS. `now` is in seconds. */
  update(reading: PresenceReading, now: number): void {
    const active = userPresent(reading);
    if (this.last && this.last.active === active && (!active || now - this.last.at < PRESENT_REPORT_SECONDS)) return;
    this.last = { active, at: now };
    this.report(active);
  }
}
