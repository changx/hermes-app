/**
 * Bridged Threads (docs/external-chat.md). A bridged Thread mirrors one outside chat,
 * for example a Telegram chat of a tg-userbot account. The server marks it with
 * `external`; what the user types in it goes to that chat, not to the agent.
 *
 * Pure helpers shared by desktop and mobile: the binding, the composer target text,
 * the chat lines (`#12 ← Alice: text`), the reply prefix and the merged "sent" row.
 * No imports: tests load this file directly.
 */

/** The outside chat of a bridged Thread (plugin `thread_external`). */
export type ThreadExternal = Readonly<{ source: string; account: string; chat_id: string; chat_kind: 'dm' | 'group' }>;

/**
 * `external` of a Thread row. A malformed value gives `undefined`: the field only adds
 * display, so it never makes a Thread row invalid.
 */
export function parseThreadExternal(value: unknown): ThreadExternal | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const { source, account, chat_id, chat_kind } = value as Record<string, unknown>;
  if (typeof source !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(source)) return undefined;
  if (typeof account !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(account)) return undefined;
  if (typeof chat_id !== 'string' || !/^[\x21-\x7e]{1,64}$/.test(chat_id)) return undefined;
  if (chat_kind !== 'dm' && chat_kind !== 'group') return undefined;
  return { source, account, chat_id, chat_kind };
}

const SERVICES: Readonly<Record<string, string>> = { telegram: 'Telegram' };
/** Display name of the outside service. */
export const externalService = (source: string): string => SERVICES[source] ?? source.charAt(0).toUpperCase() + source.slice(1);

/** What the composer of a bridged Thread shows. */
export type ExternalTarget = Readonly<{
  service: string; /** The chat's name: the Thread title without the bridge's prefix. */ name: string; account: string; group: boolean;
  /** Short visible text, for example "To James on Telegram". */ label: string;
  /** Visible account part, for example "as jacob". */ sender: string;
  placeholder: string; /** One full sentence for tooltips and screen readers. */ hint: string;
}>;

/** The composer target of a bridged Thread. `title` is the Thread title (tg-userbot names Threads "TG · <chat>"). */
export function externalTarget(external: ThreadExternal, title: string): ExternalTarget {
  const service = externalService(external.source);
  const plain = title.replace(/\s+/g, ' ').trim().replace(/^TG\s*·\s*/i, '').trim();
  const name = plain || (external.chat_kind === 'group' ? 'this group' : 'this chat');
  return { service, name, account: external.account, group: external.chat_kind === 'group',
    label: `To ${name} on ${service}`, sender: `as ${external.account}`, placeholder: `Message ${name} on ${service}`,
    hint: `Messages you send here go to ${external.chat_kind === 'group' ? 'the group ' : ''}${name} on ${service}, from the account ${external.account}.` };
}

/** One chat message line of a bridged Thread. `text` holds every line of a multi-line message. */
export type ExternalLine = Readonly<{ id: number; kind: 'in' | 'out' | 'edit' | 'delete'; sender: string; replyTo?: number; text: string }>;

// `#12 ← Alice ↩#10: text`, `#13 → Me: text`, `#12 ✎ Alice: new text`, `#12 🗑 deleted` (tg-userbot docs/design.md section 3.2).
const LINE = /^#(\d{1,15}) (←|→|✎) (.*?)(?: ↩#(\d{1,15}))?:(?: (.*))?$/u;
const DELETED = /^#(\d{1,15}) 🗑 /u;
const KIND = { '←': 'in', '→': 'out', '✎': 'edit' } as const;

type Segment = { line?: ExternalLine; raw: string[] };
function segments(text: string): Segment[] {
  const result: Segment[] = [];
  for (const raw of text.split('\n')) {
    const value = raw.replace(/\s+$/, ''), head = LINE.exec(value), gone = head ? null : DELETED.exec(value);
    if (head) result.push({ raw: [raw], line: { id: Number(head[1]), kind: KIND[head[2] as keyof typeof KIND], sender: head[3], ...(head[4] ? { replyTo: Number(head[4]) } : {}), text: head[5] ?? '' } });
    else if (gone) result.push({ raw: [raw], line: { id: Number(gone[1]), kind: 'delete', sender: '', text: '' } });
    else {
      const last = result[result.length - 1];
      // A line without a head continues the message above it; text before the first head is not a message.
      if (last?.line && last.line.kind !== 'delete') { last.raw.push(raw); last.line = { ...last.line, text: `${last.line.text}\n${value}` }; }
      else if (last && !last.line) last.raw.push(raw);
      else result.push({ raw: [raw] });
    }
  }
  return result;
}

/** The chat message lines in one message row, in order. */
export const externalLines = (text: string): ExternalLine[] => segments(text).flatMap(segment => segment.line ? [segment.line] : []);

/** A message the user can reply to, with a one-line label for a menu. */
export type ReplyTarget = Readonly<{ id: number; label: string }>;
export function replyTargets(text: string): ReplyTarget[] {
  const seen = new Set<number>(), result: ReplyTarget[] = [];
  for (const line of externalLines(text)) {
    if ((line.kind !== 'in' && line.kind !== 'out') || seen.has(line.id)) continue;
    seen.add(line.id);
    const body = line.text.replace(/\s+/g, ' ').trim(), short = body.length > 60 ? `${body.slice(0, 59)}…` : body;
    result.push({ id: line.id, label: `#${line.id} ${line.sender}${short ? `: ${short}` : ''}` });
  }
  return result;
}

/** The composer text as a reply to message `id`: `#12 text`. An earlier reply prefix is replaced. */
export function replyDraft(draft: string, id: number): string {
  return `#${id} ${draft.replace(/^\s*#\d+(?:[ \t]+|$)/, '')}`;
}

/** The message id in the bridge's answer to a sent input ("✓ … #39"). */
export function sentAnswerId(text: string): number | undefined {
  const match = /^✓[^\n]*#(\d{1,15})\s*$/u.exec(text.trim());
  return match ? Number(match[1]) : undefined;
}

type Row = Readonly<{ role: string; text: string; displayKind?: string; refSeq?: number; attachments?: readonly unknown[] }>;
/** `sentId` on a user row: the chat message this input became. */
export type SentRow<T> = T & Readonly<{ sentId?: number }>;
export type MergedRows<T> = Readonly<{
  rows: SentRow<T>[];
  /** A row that is not shown → the row that stands for it (both `refSeq`). */
  alias: ReadonlyMap<number, number>;
  /** A shown row → the rows it stands for. */
  merged: ReadonlyMap<number, readonly number[]>;
}>;

const NONE = new Map<number, never>();
const cache = new WeakMap<object, { signature: string; row: unknown }>();
function reuse<T extends object>(source: T, signature: string, make: () => T): T {
  const old = cache.get(source);
  if (old?.signature === signature) return old.row as T;
  const row = make();
  cache.set(source, { signature, row });
  return row;
}

/**
 * A sent input shows as one row. In a bridged Thread a sent input gives three rows: the input,
 * the bridge's answer ("✓ … #39") and the chat line that comes back ("#39 → Me: text").
 * The input row stays and gets `sentId`; the answer and the returned line are not shown.
 *
 * Rules: an answer belongs to the oldest input above it that has no answer yet, with only inputs
 * and answers between them. A failed send ("✗ …") keeps its own row. Lines of other messages in
 * the same row stay. Unchanged rows keep their objects, and a changed row keeps its object while
 * its result is the same.
 */
export function mergeSentRows<T extends Row>(rows: readonly T[]): MergedRows<T> {
  const sent = new Map<number, number>(), hidden = new Map<number, number>(), owner = new Map<number, number>();
  let waiting: number[] = [];
  rows.forEach((row, index) => {
    if (row.refSeq === undefined) return; // Not on the server yet: it has no place among the answers.
    if (row.role === 'user') { waiting.push(index); return; }
    if (row.role === 'assistant' && row.displayKind === 'direct') {
      const input = waiting.shift(), id = sentAnswerId(row.text);
      if (input !== undefined && id !== undefined && !owner.has(id)) { sent.set(input, id); owner.set(id, input); hidden.set(index, input); }
      return;
    }
    waiting = [];
  });
  if (!sent.size) return { rows: rows as unknown as SentRow<T>[], alias: NONE, merged: NONE };
  const result: SentRow<T>[] = [], alias = new Map<number, number>(), merged = new Map<number, number[]>();
  const stand = (from: T, input: number) => {
    const to = rows[input].refSeq!;
    alias.set(from.refSeq!, to);
    const list = merged.get(to);
    if (list) list.push(from.refSeq!); else merged.set(to, [from.refSeq!]);
  };
  rows.forEach((row, index) => {
    const id = sent.get(index);
    if (id !== undefined) { result.push(reuse(row, `sent:${id}`, () => ({ ...row, sentId: id }))); return; }
    const input = hidden.get(index);
    if (input !== undefined) { stand(row, input); return; }
    if (row.role !== 'assistant' || row.displayKind === 'direct' || !row.text.includes('→')) { result.push(row); return; }
    const parts = segments(row.text), kept = parts.filter(part => !(part.line?.kind === 'out' && (owner.get(part.line.id) ?? index) < index));
    if (kept.length === parts.length) { result.push(row); return; }
    const text = kept.flatMap(part => part.raw).join('\n').replace(/\s+$/, '');
    if (!text.trim() && !row.attachments?.length && row.refSeq !== undefined) { stand(row, owner.get(parts.find(part => !kept.includes(part))!.line!.id)!); return; }
    result.push(reuse(row, `text:${text}`, () => ({ ...row, text })));
  });
  return { rows: result, alias, merged };
}
