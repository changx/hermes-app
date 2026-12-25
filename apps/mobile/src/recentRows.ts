import { inRecents } from '../../../packages/client/src/recents.ts';
import { hasTodo, withoutTodo } from '../../../packages/client/src/todo.ts';
import { frequentSessionLabels, sessionQueryScore, type SessionQuery } from '../../../packages/client/src/sessionSearch.ts';
import { messageMatches, type SessionTextHit } from '../../../packages/client/src/sessionText.ts';
import type { ExternalAutoReply } from '../../../packages/client/src/externalChat.ts';

/** Directory data the Recents tab reads from one connection. */
type Directory = {
  isCatalogueReady: boolean;
  supportsSessionLabels?: boolean;
  channels: ReadonlyMap<string, { id: string; name: string }>;
  threads: ReadonlyMap<string, {
    id: string; project_id: string; title: string; title_alphabet?: string; markers?: readonly string[]; archived?: boolean | number; running?: boolean;
    completed_unread?: boolean; last_message_at?: number; origin?: 'user' | 'automation'; participated?: boolean; side_of?: unknown; external?: { source: string; auto_reply?: ExternalAutoReply };
  }>;
};
export type RecentSource = Readonly<{ slot: string; name: string; client: Directory | null }>;
/** A side chat (docs/side-chat.md) that is running or has an unread result, shown on its source Session's row. */
export type SideStatus = Readonly<{ id: string; title: string; running: boolean; completedUnread: boolean }>;
export type RecentRow = Readonly<{
  key: string; slot: string; id: string; title: string; channelId: string; channelName: string; connectionName: string;
  running: boolean; completedUnread: boolean; lastMessageAt?: number;
  /** Newest activity of the Session or any of its side chats; the list order and the row time use it. */
  activeAt?: number;
  /** A side chat of this Session is running; the Session sorts with the running ones. */
  sideRunning: boolean;
  /** Side chats that are running or have an unread result: running first, then newest activity. */
  sides: readonly SideStatus[];
  /** Labels, only from connections that support them. */
  markers: readonly string[]; titleAlphabet?: string;
  /** Bridged sessions (docs/external-chat.md): the outside service, for example `telegram`. */
  external?: string;
  /** The chat's auto-reply state, when the bridge reports it. */
  externalAuto?: ExternalAutoReply;
}>;
export type ChannelChoice = Readonly<{ key: string; slot: string; id: string; name: string; connectionName: string }>;

/**
 * Recents across every saved connection: owned by the user, active in the
 * last 72 hours or running. Running first, then newest activity. A side
 * chat's activity counts for its source Session: a running side chat keeps
 * the source with the running rows, and a side chat message moves it up. Same rule as
 * the desktop sidebar (packages/client/src/recents.ts).
 */
export function recentRows(connections: readonly RecentSource[], nowSeconds: number): RecentRow[] {
  return listedRows(connections, (thread, side) => inRecents({ origin: thread.origin, participated: thread.participated,
    running: thread.running === true || side.running, lastMessageAt: latest(thread.last_message_at, side.at) }, nowSeconds))
    .sort(runningFirst);
}

/** Todo: every flagged Thread of every connection, any age. Running first, then newest activity (same as the desktop sidebar). */
export function todoRows(connections: readonly RecentSource[]): RecentRow[] {
  return listedRows(connections).filter(row => hasTodo(row.markers)).sort(runningFirst);
}

/** Running first (the Session or one of its side chats), then newest activity of the Session and its side chats. */
const isRunning = (row: RecentRow): boolean => row.running || row.sideRunning;
const runningFirst = (a: RecentRow, b: RecentRow): number => Number(isRunning(b)) - Number(isRunning(a))
  || (b.activeAt ?? 0) - (a.activeAt ?? 0) || a.title.localeCompare(b.title) || a.key.localeCompare(b.key);

const latest = (a: number | undefined, b: number | undefined): number | undefined => a === undefined ? b : b === undefined ? a : Math.max(a, b);

type DirectoryThread = Directory['threads'] extends ReadonlyMap<string, infer T> ? T : never;
/** What the side chats of one source Session add to its row. */
type SideSummary = { running: boolean; at?: number; shown: (SideStatus & { at: number })[] };
const NO_SIDES: SideSummary = { running: false, shown: [] };

/** Side chats by source Thread ID; archived side chats do not count. */
function sideSummaries(client: Directory): Map<string, SideSummary> {
  const groups = new Map<string, SideSummary>();
  for (const thread of client.threads.values()) {
    const source = sourceOf(thread.side_of);
    if (!source || source === thread.id || thread.archived) continue;
    const group = groups.get(source) ?? { running: false, shown: [] };
    const running = thread.running === true, unread = thread.completed_unread === true;
    group.running ||= running;
    group.at = latest(group.at, thread.last_message_at);
    if (running || unread) group.shown.push({ id: thread.id, title: thread.title, running, completedUnread: unread, at: thread.last_message_at ?? 0 });
    groups.set(source, group);
  }
  for (const group of groups.values())
    group.shown.sort((a, b) => Number(b.running) - Number(a.running) || b.at - a.at || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  return groups;
}
const sourceOf = (sideOf: unknown): string | undefined => {
  const id = sideOf && typeof sideOf === 'object' ? (sideOf as { thread_id?: unknown }).thread_id : undefined;
  return typeof id === 'string' && id ? id : undefined;
};

/** Every listed, non-archived Thread of every ready connection. */
function listedRows(connections: readonly RecentSource[], keep: (thread: DirectoryThread, sides: SideSummary) => boolean = () => true): RecentRow[] {
  const rows: RecentRow[] = [];
  for (const runtime of connections) {
    const client = runtime.client;
    if (!client?.isCatalogueReady) continue;
    const sideGroups = sideSummaries(client);
    for (const thread of client.threads.values()) {
      const channel = client.channels.get(thread.project_id);
      // Side chats (docs/side-chat.md) are never rows of their own: their state shows on the source Session's row.
      if (!channel || thread.archived || thread.side_of) continue;
      const side = sideGroups.get(thread.id) ?? NO_SIDES;
      if (!keep(thread, side)) continue;
      const activeAt = latest(thread.last_message_at, side.at);
      rows.push({ key: `${runtime.slot}:${thread.id}`, slot: runtime.slot, id: thread.id, title: thread.title,
        channelId: channel.id, channelName: channel.name, connectionName: runtime.name,
        running: thread.running === true, completedUnread: thread.completed_unread === true,
        sideRunning: side.running, sides: side.shown.map(({ at: _at, ...status }) => status),
        ...(activeAt === undefined ? {} : { activeAt }),
        markers: client.supportsSessionLabels ? [...(thread.markers ?? [])] : [],
        ...(thread.title_alphabet === undefined ? {} : { titleAlphabet: thread.title_alphabet }),
        ...(thread.external?.source ? { external: thread.external.source } : {}),
        ...(thread.external?.auto_reply ? { externalAuto: thread.external.auto_reply } : {}),
        ...(thread.last_message_at === undefined ? {} : { lastMessageAt: thread.last_message_at }) });
    }
  }
  return rows;
}

/**
 * Search from the Recents tab: every listed Thread (not only the last 72
 * hours), the same keyword and AND-label matching as the desktop sidebar.
 * Best match first; ties go running first, then newest activity.
 */
export function searchRecentRows(connections: readonly RecentSource[], query: SessionQuery): RecentRow[] {
  return listedRows(connections)
    .map(row => ({ row, score: sessionQueryScore({ title: row.title, title_alphabet: row.titleAlphabet, markers: row.markers }, query, row.channelName) }))
    .filter(item => Number.isFinite(item.score))
    .sort((a, b) => a.score - b.score || runningFirst(a.row, b.row))
    .map(item => item.row);
}

/** One file search result, from one connection. Fields follow the plugin's file search row. */
export type FileHit = Readonly<{ id: string; thread_id: string; name?: string; size?: number; state: string; created_at: number;
  ref_seq: number | null; list: 'delivered' | 'uploaded'; caption?: string; thread_title: string; channel_name: string | null; rank?: number }>;
export type FileHitRow = Readonly<{ key: string; slot: string; connectionName: string; file: FileHit }>;

/**
 * File results of the Recents search, from every connection that searched: ranked results
 * (semantic search) first by rank, interleaving connections, then the newest.
 * A row key names its connection, so the same attachment ID on two servers stays two rows.
 */
export function mergeFileHits(results: readonly Readonly<{ slot: string; name: string; items: readonly FileHit[] }>[], limit = 30): FileHitRow[] {
  return results.flatMap(result => result.items.map(file => ({ key: `${result.slot}:${file.id}`, slot: result.slot, connectionName: result.name, file })))
    .sort((a, b) => (a.file.rank ?? Infinity) - (b.file.rank ?? Infinity) || b.file.created_at - a.file.created_at || a.key.localeCompare(b.key))
    .slice(0, limit);
}

/** One Session whose messages match, from one connection. The key names the connection, like a Recents row key. */
export type MessageHitRow = Readonly<{ key: string; slot: string; connectionName: string; hit: SessionTextHit }>;

/**
 * Message results of the Recents search: Sessions already listed by title (`shown`, Recents row keys)
 * are left out, and several servers merge by rank (each server's best first).
 */
export function mergeMessageHits(results: readonly Readonly<{ slot: string; name: string; items: readonly SessionTextHit[] }>[], shown: ReadonlySet<string>, limit = 20): MessageHitRow[] {
  const pages = results.map(result => result.items.map((hit): MessageHitRow => ({ key: `${result.slot}:${hit.thread_id}`, slot: result.slot, connectionName: result.name, hit })));
  return messageMatches(pages, shown, row => row.key, limit);
}

/** Quick label filter: the five labels on the most listed Threads (same rule as the desktop sidebar). */
export function quickLabels(connections: readonly RecentSource[], limit = 5): string[] {
  // The flag is not a quick filter: the Todo section already lists flagged Threads.
  return frequentSessionLabels(listedRows(connections).map(row => ({ ...row, markers: withoutTodo(row.markers) })), limit);
}

/** Every channel the new-Thread page can target, by connection then name. */
export function channelChoices(connections: readonly RecentSource[]): ChannelChoice[] {
  const choices: ChannelChoice[] = [];
  for (const runtime of connections) {
    if (!runtime.client?.isCatalogueReady) continue;
    for (const channel of runtime.client.channels.values())
      choices.push({ key: `${runtime.slot}:${channel.id}`, slot: runtime.slot, id: channel.id, name: channel.name, connectionName: runtime.name });
  }
  return choices.sort((a, b) => a.connectionName.localeCompare(b.connectionName) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}

/**
 * Preselected channel: the channel of the Thread the user was most recently
 * active in (any of their Threads, not only the last 72 hours); otherwise the
 * first choice.
 */
export function recentChannel(connections: readonly RecentSource[], choices: readonly ChannelChoice[]): ChannelChoice | null {
  let best: { key: string; at: number } | null = null;
  for (const runtime of connections) {
    const client = runtime.client;
    if (!client?.isCatalogueReady) continue;
    for (const thread of client.threads.values()) {
      if (thread.archived || thread.last_message_at === undefined || !client.channels.has(thread.project_id)) continue;
      if (thread.origin === 'automation' && thread.participated !== true) continue;
      if (!best || thread.last_message_at > best.at) best = { key: `${runtime.slot}:${thread.project_id}`, at: thread.last_message_at };
    }
  }
  return (best && choices.find(choice => choice.key === best!.key)) ?? choices[0] ?? null;
}
