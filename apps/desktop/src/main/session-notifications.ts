import type { DesktopSnapshot } from '../shared/desktop-api';

/**
 * Desktop system notifications (docs/desktop-notifications.md). The Mac app shows the same events as the phone's
 * APNs notifications, from the live data it already receives, while it runs:
 * - complete / result: a Session's completed-result marker moves to a new unread version (every Session in the
 *   directory, every connection);
 * - approval / input: a new pending approval, question or vault prompt on an open Session page;
 * - failed: a message on an open Session page whose task failed.
 * Pure logic: the main process feeds snapshots and shows what `observe` returns.
 */
export type SessionNoticeKind = 'complete' | 'result' | 'approval' | 'input' | 'failed';
/** Same sentences as the plugin's APNs alerts: no message text leaves the Session. */
export const NOTICE_BODIES: Readonly<Record<SessionNoticeKind, string>> = {
  complete: 'Your task is complete.',
  result: 'A new result is available.',
  approval: 'Your approval is needed.',
  input: 'Your input is needed.',
  failed: 'Your task needs attention.',
};
export type SessionNotice = Readonly<{ key: string; threadId: string; kind: SessionNoticeKind; title: string; body: string }>;
type Snapshot = Pick<DesktopSnapshot, 'threads' | 'sessionPages'>;

/** A failure older than this is history (loaded on scroll), not news. */
export const FAILURE_NEWS_SECONDS = 15 * 60;

export class SessionNotices {
  /** Last result version seen per Session. Kept when a Session leaves the list, so a reconnect does not notify again. */
  private readonly results = new Map<string, number>();
  /** Events already seen per open page; a closed page starts over when it opens again. */
  private readonly pages = new Map<string, Set<string>>();
  constructor(private readonly startedAt: number) {}

  /** Notices for what changed since the last call. `now` is in seconds. */
  observe(snapshot: Snapshot, now: number): SessionNotice[] {
    const notices: SessionNotice[] = [], titles = new Map(snapshot.threads.map(t => [t.id, t.title]));
    const add = (threadId: string, kind: SessionNoticeKind, key: string) =>
      notices.push({ key, threadId, kind, title: titles.get(threadId) || 'Hermes', body: NOTICE_BODIES[kind] });
    for (const thread of snapshot.threads) {
      const version = thread.resultVersion ?? 0, seen = this.results.get(thread.id);
      this.results.set(thread.id, Math.max(version, seen ?? 0));
      // Bridged Sessions get outside chat messages; the phone gets no alert for them either.
      if (!thread.completedUnread || thread.external || version <= (seen ?? 0)) continue;
      // A Session seen for the first time notifies only when its last message is new (a new automation Session),
      // not when an old unread Session arrives with the first directory read or a reconnect.
      if (seen === undefined && !((thread.lastMessageAt ?? 0) >= this.startedAt)) continue;
      add(thread.id, thread.origin === 'automation' ? 'result' : 'complete', `result:${thread.id}:${version}`);
    }
    const open = new Set<string>();
    for (const page of snapshot.sessionPages ?? []) {
      if (page.loadingMessages) { if (this.pages.has(page.id)) open.add(page.id); continue; }
      open.add(page.id);
      const events: [string, SessionNoticeKind][] = [
        ...page.interactions.map(i => [`interaction:${i.id}`, i.kind === 'approval' ? 'approval' : 'input'] as [string, SessionNoticeKind]),
        ...(page.vaultPrompts ?? []).map(p => [`vault:${p.id}`, 'input'] as [string, SessionNoticeKind]),
        ...page.messages.filter(m => (m.processing === 'failed' || m.receiptState === 'failed') && (m.createdAt ?? 0) >= now - FAILURE_NEWS_SECONDS)
          .map(m => [`failed:${m.receiptId ?? m.id}`, 'failed'] as [string, SessionNoticeKind]),
      ];
      const seen = this.pages.get(page.id);
      if (!seen) { this.pages.set(page.id, new Set(events.map(([key]) => key))); continue; }
      for (const [key, kind] of events) if (!seen.has(key)) { seen.add(key); add(page.id, kind, `${key}:${page.id}`); }
    }
    for (const id of this.pages.keys()) if (!open.has(id)) this.pages.delete(id);
    return notices;
  }
}

/** Foreground rule (same as the phone): only a Session that is on screen in the focused window stays silent. */
export function showsNotice(notice: SessionNotice, windowFocused: boolean, shownThreadIds: readonly string[]): boolean {
  return !(windowFocused && shownThreadIds.includes(notice.threadId));
}
