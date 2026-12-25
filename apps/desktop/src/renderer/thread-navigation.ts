import type { DesktopThread } from "../shared/desktop-api";
import { inRecents, RECENT_WINDOW_SECONDS } from '../../../../packages/client/src/recents';
import { runningFirst, todoSessions } from '../../../../packages/client/src/todo';
import { emptyLabelFilter, labelFilterActive, matchesLabels, type LabelFilter } from '../../../../packages/client/src/sessionLabels';

export const THREAD_BATCH = 24;

export const orderedThreads = (threads: readonly DesktopThread[], channelId?: string): DesktopThread[] =>
  threads.filter((thread) => !channelId || thread.channelId === channelId)
    .sort(runningFirst);

// Running sessions and sessions with an unread result are always in the
// initial window, so a Project count never points at hidden rows.
const pinned = (thread: DesktopThread) => thread.running === true || thread.completedUnread === true;

export const threadWindow = (threads: readonly DesktopThread[], channelId: string, now: number, olderBatches = 0, filter: LabelFilter = emptyLabelFilter()) => {
  const ordered = orderedThreads(threads.filter(thread => matchesLabels(thread.markers, filter)), channelId);
  const others = ordered.filter(thread => !pinned(thread));
  const recentCount = others.filter(thread => thread.lastMessageAt !== undefined && thread.lastMessageAt >= now / 1000 - RECENT_WINDOW_SECONDS).length;
  const count = Math.min(THREAD_BATCH, labelFilterActive(filter) ? others.length : recentCount) + Math.max(0, olderBatches) * THREAD_BATCH;
  const shown = new Set(others.slice(0, count));
  return { rows: ordered.filter(thread => pinned(thread) || shown.has(thread)), hasMore: others.length > count };
};

/**
 * Sidebar Recents: Sessions from every Project and connection with activity in
 * the trailing 72 hours, plus running Sessions, that the user owns (see
 * packages/client/src/recents.ts). Running first, then newest activity.
 * Every running Session is shown; the others come RECENT_BATCH at a time.
 */
export const RECENT_BATCH = 10;

/** Side chats by source Session ID (`sideChatsBySource`); only their state and activity time are read. */
export type SideActivity = ReadonlyMap<string, readonly Pick<DesktopThread, 'running' | 'lastMessageAt'>[]>;

/**
 * The state that places a Session in Recents and Todo (docs/side-chat.md): a running
 * side chat counts as running, and the newest side chat message counts as activity.
 * The row itself still shows only the Session's own Running and unread state.
 */
const withSides = (thread: DesktopThread, sides?: SideActivity): DesktopThread => {
  const list = sides?.get(thread.id);
  if (!list?.length) return thread;
  const times = [thread.lastMessageAt, ...list.map(side => side.lastMessageAt)].filter((at): at is number => at !== undefined);
  return { ...thread, running: thread.running === true || list.some(side => side.running === true), ...(times.length ? { lastMessageAt: Math.max(...times) } : {}) };
};
/** Orders Sessions by their state with side chats, and returns the original rows. */
const placed = (threads: readonly DesktopThread[], sides?: SideActivity) => {
  const original = new Map<DesktopThread, DesktopThread>();
  for (const thread of threads) original.set(withSides(thread, sides), thread);
  return { keys: [...original.keys()], rowOf: (key: DesktopThread) => original.get(key)! };
};

export const recentWindow = (threads: readonly DesktopThread[], now: number, batches = 0, sides?: SideActivity) => {
  const { keys, rowOf } = placed(threads, sides);
  const rows = keys.filter(thread => inRecents(thread, now / 1000)).sort(runningFirst);
  const running = rows.filter(thread => thread.running === true), others = rows.filter(thread => thread.running !== true);
  const count = (Math.max(0, batches) + 1) * RECENT_BATCH;
  return { rows: [...running, ...others.slice(0, count)].map(rowOf), hasMore: others.length > count };
};

/** Sidebar Todo: every flagged Session of any age, running first (side chats included), then newest activity. */
export const todoWindow = (threads: readonly DesktopThread[], batches = 0, sides?: SideActivity) => {
  const { keys, rowOf } = placed(threads, sides);
  const rows = todoSessions(keys), count = (Math.max(0, batches) + 1) * THREAD_BATCH;
  return { rows: rows.slice(0, count).map(rowOf), hasMore: rows.length > count };
};
