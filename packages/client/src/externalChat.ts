/**
 * Bridged Threads (docs/external-chat.md). A bridged Thread mirrors one outside chat,
 * for example a Telegram chat of a tg-userbot account. The server marks it with
 * `external`; what the user types in it goes to that chat, not to the agent.
 *
 * Pure helpers shared by desktop and mobile: the binding, the composer target text,
 * the chat lines (`#12 ← Alice: text`), the reply prefix and the merged "sent" row.
 * No imports: tests load this file directly.
 */

/**
 * Automatic handling of the chat by the bridge (plugin `thread_external_auto_reply`): its state and the two
 * commands that switch it. `paused_until` is a Unix time in seconds; a time in the past means "not paused".
 */
export type ExternalAutoReply = Readonly<{ state: 'on' | 'off'; paused_until?: number; on_command: string; off_command: string;
  /** Plugin `thread_external_reply_modes`: the id of the current reply mode, one of `modes`. */ mode?: string;
  /** The reply modes the bridge offers for this chat; each has its own command. Absent: a plain on/off switch. */ modes?: readonly ExternalReplyMode[];
  /** Plugin `thread_external_suggestion` (tg-userbot assist mode): suggested replies wait in a side chat of this Thread. */ suggestion?: ExternalSuggestion }>;

/** Open suggested replies of a bridged chat: how many, and the side chat that holds the newest one. */
export type ExternalSuggestion = Readonly<{ count: number; thread_id: string }>;

/** One reply mode of a bridged chat, for example `{ id: 'decide', label: 'When needed', command: '/tg-reply decide' }`. */
export type ExternalReplyMode = Readonly<{ id: string; label: string; command: string }>;

/** The outside chat of a bridged Thread (plugin `thread_external`). */
export type ThreadExternal = Readonly<{ source: string; account: string; chat_id: string; chat_kind: 'dm' | 'group'; auto_reply?: ExternalAutoReply }>;

const SWITCH_COMMAND = /^\/[a-z][a-z0-9_-]{0,31}(?: [\x21-\x7e]{1,32}){0,3}$/;
const MODE_ID = /^[a-z][a-z0-9_-]{0,15}$/;

/** A file left at its original message by an outside chat (plugin `external_message_files`). */
export type ExternalFile = Readonly<{ key: string; name: string; size: number; mime?: string; command?: string;
  state: 'remote' | 'fetching' | 'failed' | 'attached'; error?: string; attachment_id?: string }>;

/** Optional display metadata must never invalidate a history row. Drop malformed items, keeping the others in order. */
export function parseExternalFiles(value: unknown): ExternalFile[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const files: ExternalFile[] = [], keys = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const { key, name, size, mime, command, state, error, attachment_id } = item as Record<string, unknown>;
    if (typeof key !== 'string' || !/^[A-Za-z0-9_.:-]{1,64}$/.test(key) || keys.has(key)) continue;
    if (typeof name !== 'string' || !name.length || [...name].length > 180 || /[/\\\u0000\r\n]/u.test(name) || name === '.' || name === '..') continue;
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) continue;
    if (state !== 'remote' && state !== 'fetching' && state !== 'failed' && state !== 'attached') continue;
    if (mime !== undefined && (typeof mime !== 'string' || mime.length > 127 || !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+\/[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(mime))) continue;
    if (command !== undefined && (typeof command !== 'string' || !SWITCH_COMMAND.test(command))) continue;
    if (error !== undefined && (typeof error !== 'string' || !error.length || [...error].length > 200)) continue;
    if (state === 'failed' && error === undefined) continue;
    if (attachment_id !== undefined && (typeof attachment_id !== 'string' || !/^att_[A-Za-z0-9_-]{1,128}$/.test(attachment_id))) continue;
    if (state === 'attached' && attachment_id === undefined) continue;
    files.push({ key, name, size, state, ...(mime === undefined ? {} : { mime: mime as string }),
      ...(command === undefined ? {} : { command: command as string }), ...(error === undefined ? {} : { error: error as string }),
      ...(attachment_id === undefined ? {} : { attachment_id: attachment_id as string }) });
    keys.add(key);
    if (files.length === 10) break;
  }
  return files.length ? files : undefined;
}

/** A command failure is user-facing bridge text, unlike a transport/protocol exception. */
export class ExternalFileFetchError extends Error {
  constructor(reason: string) { super(reason); this.name = 'ExternalFileFetchError'; }
}
export const externalFileFailure = (error: unknown): string => error instanceof ExternalFileFetchError ? error.message : 'The file could not be downloaded. Try again.';

/** Both apps use this card projection; `pending`/`failure` are temporary UI feedback, never changes to the message. */
export function externalFileCard(file: ExternalFile, pending = false, failure?: string): Readonly<{
  state: ExternalFile['state'] | 'too_large'; status?: string; action?: 'Download' | 'Retry';
}> {
  if (file.state === 'attached') return { state: 'attached', status: 'Attached' };
  if (file.state === 'fetching' || pending) return { state: 'fetching', status: 'Downloading…' };
  if (failure || file.state === 'failed') return { state: 'failed', status: failure || file.error || 'The file could not be downloaded.', ...(file.command ? { action: 'Retry' as const } : {}) };
  return file.command ? { state: 'remote', action: 'Download' } : { state: 'too_large', status: 'Too large for the App' };
}

/** A zero byte count means that the bridge does not know the size, not that the file is empty. */
export function externalFileSize(bytes: number): string {
  if (!bytes) return 'Size unknown';
  if (bytes < 1024) return `${bytes} B`;
  const unit = bytes < 1024 ** 2 ? 1 : bytes < 1024 ** 3 ? 2 : 3;
  return `${Number((bytes / 1024 ** unit).toFixed(1))} ${['B', 'KB', 'MB', 'GB'][unit]}`;
}

/** State of a message action (plugin `external_message_actions`): what its button shows. */
export type ExternalActionState = 'ready' | 'running' | 'done' | 'failed' | 'hidden';
/** A button on an external message, for example "Send to Telegram" on a suggested reply (tg-userbot assist mode). */
export type ExternalAction = Readonly<{ key: string; label: string; command: string; style: 'primary' | 'default'; state: ExternalActionState; note?: string }>;

const ACTION_STATES: readonly string[] = ['ready', 'running', 'done', 'failed', 'hidden'];
// No control characters except line breaks in a note, none at all in a label.
const hasControl = (text: string, breaks: boolean) => [...text].some(c => { const n = c.codePointAt(0)!; return (n < 32 && !(breaks && (c === '\n'))) || (n >= 127 && n < 160); });

/** The `actions` of a message. Malformed items are dropped one by one; the message and its text stay. */
export function parseExternalActions(value: unknown): ExternalAction[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const actions: ExternalAction[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const { key, label, command, style, state, note } = item as Record<string, unknown>;
    if (typeof key !== 'string' || !/^[A-Za-z0-9_.:-]{1,64}$/.test(key) || actions.some(a => a.key === key)) continue;
    if (typeof label !== 'string' || !label.length || [...label].length > 40 || label.trim() !== label || hasControl(label, false)) continue;
    if (typeof command !== 'string' || !SWITCH_COMMAND.test(command) || actions.some(a => a.command === command)) continue;
    if (style !== undefined && style !== 'primary' && style !== 'default') continue;
    if (typeof state !== 'string' || !ACTION_STATES.includes(state)) continue;
    if (note !== undefined && (typeof note !== 'string' || !note.length || [...note].length > 200 || hasControl(note, true))) continue;
    actions.push({ key, label, command, style: style === 'primary' ? 'primary' : 'default', state: state as ExternalActionState,
      ...(note === undefined ? {} : { note: note as string }) });
    if (actions.length === 4) break;
  }
  return actions.length ? actions : undefined;
}

/** A refused action: the bridge's own answer (after `✗`), safe to show. */
export class ExternalActionError extends Error {
  constructor(reason: string) { super(reason); this.name = 'ExternalActionError'; }
}
export const externalActionFailure = (error: unknown): string => error instanceof ExternalActionError ? error.message : 'That did not work. Try again.';

/** What one action shows. `pending`/`failure` are the device's own wait and error; the server state wins when it changes. */
export type ExternalActionView = Readonly<{
  /** `button`: a button (disabled while `busy`); `note`: only the note text; `none`: nothing. */ kind: 'button' | 'note' | 'none';
  busy: boolean; /** Plain text under or beside the button: the result (`done`) or the reason of a failure. */ note?: string; failed: boolean;
}>;
export function externalActionView(action: ExternalAction, pending = false, failure?: string): ExternalActionView {
  if (action.state === 'done') return { kind: action.note ? 'note' : 'none', busy: false, failed: false, ...(action.note ? { note: action.note } : {}) };
  if (action.state === 'hidden') return { kind: action.note ? 'note' : 'none', busy: false, failed: false, ...(action.note ? { note: action.note } : {}) };
  if (action.state === 'running' || pending) return { kind: 'button', busy: true, failed: false };
  const reason = failure ?? (action.state === 'failed' ? action.note ?? 'That did not work.' : undefined);
  return { kind: 'button', busy: false, failed: reason !== undefined, ...(reason ? { note: reason } : {}) };
}
/** Stable through harmless re-reads; a server change of this action ends the device's wait for it. */
export const externalActionVersion = (action: ExternalAction): string => JSON.stringify([action.key, action.command, action.state, action.note]);

/** The entry to the waiting suggested replies of a bridged chat, or `undefined`. */
export function externalSuggestion(external: ThreadExternal | undefined): Readonly<{ threadId: string; count: number; label: string }> | undefined {
  const s = external?.auto_reply?.suggestion;
  return s ? { threadId: s.thread_id, count: s.count, label: s.count === 1 ? 'Suggested reply' : `${s.count} suggested replies` } : undefined;
}

/** The ordinary attachment list excludes files already displayed at their original position. Call only in a bridged main Session. */
export function attachmentsWithoutFiles<T extends { id: string }>(attachments: readonly T[], files?: readonly ExternalFile[]): readonly T[] {
  const ids = new Set(files?.flatMap(file => file.attachment_id ? [file.attachment_id] : []) ?? []);
  return ids.size ? attachments.filter(attachment => !ids.has(attachment.id)) : attachments;
}

/** Stable through harmless re-reads; a server state change ends optimistic feedback for just this card. */
export const externalFileVersion = (file: ExternalFile): string => JSON.stringify([file.key, file.command, file.state, file.error, file.attachment_id]);
/** `mode` and `modes` of `auto_reply`, or `undefined` when they are absent or malformed (the switch is then on/off). */
function parseModes(mode: unknown, modes: unknown): { mode: string; modes: ExternalReplyMode[] } | undefined {
  if (typeof mode !== 'string' || !Array.isArray(modes) || modes.length < 2 || modes.length > 6) return undefined;
  const list: ExternalReplyMode[] = [];
  for (const item of modes) {
    if (typeof item !== 'object' || item === null) return undefined;
    const { id, label, command } = item as Record<string, unknown>;
    if (typeof id !== 'string' || !MODE_ID.test(id) || typeof label !== 'string' || !label.trim() || label.length > 40) return undefined;
    if (typeof command !== 'string' || !SWITCH_COMMAND.test(command) || list.some(m => m.id === id || m.command === command)) return undefined;
    list.push({ id, label, command });
  }
  return list.some(m => m.id === mode) ? { mode, modes: list } : undefined;
}
/** `auto_reply` of a binding. A malformed value gives `undefined`: the Thread stays bridged, without the switch. */
export function parseAutoReply(value: unknown): ExternalAutoReply | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const { state, paused_until, on_command, off_command, mode, modes } = value as Record<string, unknown>;
  if (state !== 'on' && state !== 'off') return undefined;
  if (typeof on_command !== 'string' || typeof off_command !== 'string' || !SWITCH_COMMAND.test(on_command) || !SWITCH_COMMAND.test(off_command) || on_command === off_command) return undefined;
  const paused = typeof paused_until === 'number' && Number.isFinite(paused_until) && paused_until > 0 ? paused_until : undefined;
  const choice = parseModes(mode, modes), suggestion = parseSuggestion((value as Record<string, unknown>).suggestion);
  return { state, on_command, off_command, ...(paused === undefined ? {} : { paused_until: paused }), ...(choice ?? {}), ...(suggestion ? { suggestion } : {}) };
}
/** `suggestion` of `auto_reply`; `undefined` when absent or malformed (no entry is shown). */
function parseSuggestion(value: unknown): ExternalSuggestion | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const { count, thread_id } = value as Record<string, unknown>;
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 999) return undefined;
  return typeof thread_id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(thread_id) ? { count, thread_id } : undefined;
}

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
  const auto_reply = parseAutoReply((value as Record<string, unknown>).auto_reply);
  return { source, account, chat_id, chat_kind, ...(auto_reply ? { auto_reply } : {}) };
}

/** What the auto-reply switch of a bridged Thread shows. */
export type AutoReplySwitch = Readonly<{
  /** `paused`: on, but the user sent a message to the chat and the bridge waits. */ mode: 'on' | 'off' | 'paused';
  /** Short visible state, for example "Auto-reply on". */ label: string;
  /** Visible end of a pause, for example "until 22:56". */ until?: string;
  /** One sentence that states the present state. */ status: string;
  /** What a press does, to follow "Click to " or "Tap to ". */ action: string;
  /** The state a press asks for: on also ends a pause. */ next: 'on' | 'off';
  /** Seconds until a pause ends (the display then changes by itself). */ endsIn?: number;
  /** The reply modes, when the bridge offers them: a press opens a menu of these instead of switching on or off. */
  choices?: readonly AutoReplyChoice[];
}>;

/** One entry of the reply-mode menu. A choice of the current mode also ends a pause. */
export type AutoReplyChoice = Readonly<{ id: string; label: string; current: boolean }>;

const clockTime = (seconds: number): string => { const d = new Date(seconds * 1000); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

/** The switch for `auto` at the time `now` (Unix seconds). `clock` formats the end of a pause in local time. */
export function autoReplySwitch(auto: ExternalAutoReply, now: number, clock: (seconds: number) => string = clockTime): AutoReplySwitch {
  const current = auto.modes?.find(m => m.id === auto.mode);
  if (auto.modes && current) return modeSwitch(auto, auto.modes, current, now, clock);
  if (auto.state === 'off') return { mode: 'off', label: 'Auto-reply off', status: 'Auto-reply is off. Nobody answers this chat for you.', action: 'turn auto-reply on', next: 'on' };
  if (auto.paused_until !== undefined && auto.paused_until > now) {
    const until = `until ${clock(auto.paused_until)}`;
    return { mode: 'paused', label: 'Auto-reply paused', until, status: `Auto-reply is paused ${until}, because you sent a message to this chat.`, action: 'resume auto-reply now', next: 'on', endsIn: auto.paused_until - now };
  }
  return { mode: 'on', label: 'Auto-reply on', status: 'Auto-reply is on. The agent handles new messages in this chat.', action: 'turn auto-reply off', next: 'off' };
}

/** The switch of a bridge that offers reply modes: tg-userbot assist mode (2026-12-04). The agent prepares suggested replies
 * and never sends by itself; the mode says when it prepares them. The label names the mode, and a press opens the menu. */
function modeSwitch(auto: ExternalAutoReply, modes: readonly ExternalReplyMode[], current: ExternalReplyMode, now: number, clock: (seconds: number) => string): AutoReplySwitch {
  const choices = modes.map(m => ({ id: m.id, label: m.label, current: m.id === current.id }));
  const action = 'choose when the agent prepares replies';
  if (auto.state === 'off') return { mode: 'off', label: 'Assist off', status: 'Assist is off. The agent prepares no replies for this chat.', action, next: 'on', choices };
  const name = current.label.charAt(0).toLowerCase() + current.label.slice(1);
  if (auto.paused_until !== undefined && auto.paused_until > now) {
    const until = `until ${clock(auto.paused_until)}`;
    return { mode: 'paused', label: 'Assist paused', until, status: `Assist (${name}) is paused ${until}, because you sent a message to this chat.`, action, next: 'on', endsIn: auto.paused_until - now, choices };
  }
  return { mode: 'on', label: `Assist: ${name}`, status: `Assist is on: ${name}. The agent prepares suggested replies; only you send them.`, action, next: 'off', choices };
}

/** The command for a press: `true`/`false` = on/off, a string = that reply mode. `undefined` when the bridge did not declare it. */
export function autoReplyCommand(auto: ExternalAutoReply, choice: boolean | string): string | undefined {
  if (typeof choice === 'boolean') return choice ? auto.on_command : auto.off_command;
  return auto.modes?.find(m => m.id === choice)?.command;
}

const SERVICES: Readonly<Record<string, string>> = { telegram: 'Telegram' };
/** The mark of a bridged Session in a list: its text, and the auto-reply state when the bridge reports it. */
export type ExternalMarkView = Readonly<{
  /** For example "Telegram chat" or "Telegram chat, auto-reply paused until 22:56". */ label: string;
  /** Absent when the bridge reports no state: the mark then shows no state. */ mode?: AutoReplySwitch['mode'];
  /** Seconds until a pause ends (the mark then changes by itself). */ endsIn?: number;
}>;

/** The list mark for `external` at the time `now` (Unix seconds). */
export function externalMark(external: ThreadExternal, now: number, clock?: (seconds: number) => string): ExternalMarkView {
  const chat = `${externalService(external.source)} chat`;
  if (!external.auto_reply) return { label: chat };
  const view = autoReplySwitch(external.auto_reply, now, clock);
  const state = view.label.charAt(0).toLowerCase() + view.label.slice(1);
  return { label: `${chat}, ${view.until ? `${state} ${view.until}` : state}`, mode: view.mode, ...(view.endsIn === undefined ? {} : { endsIn: view.endsIn }) };
}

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

/** The outside chat's time of each message in an external row (plugin `external_message_times`): message id -> Unix seconds. */
export type ExternalTimes = Readonly<Record<string, number>>;
/** Valid entries of a message's `times`; `undefined` when none is valid. */
export function parseExternalTimes(value: unknown): ExternalTimes | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const result: Record<string, number> = {};
  for (const [id, at] of Object.entries(value as Record<string, unknown>))
    if (/^\d{1,15}$/.test(id) && typeof at === 'number' && Number.isFinite(at) && at >= 0 && at <= 1e11) result[id] = at;
  return Object.keys(result).length ? result : undefined;
}

/** One part of an external row shown on its own line: a chat message with its time, or other text. */
export type TimedLine = Readonly<{ text: string; at?: number }>;
/** The row text split into its chat messages, each with the time from `times`. `undefined` when no message has a time,
 * so the row shows as one text. A line without a head (text before the first message) has no time. */
export function externalTimedLines(text: string, times: ExternalTimes | undefined): TimedLine[] | undefined {
  if (!times) return undefined;
  const parts = segments(text).map(segment => {
    const at = segment.line ? times[String(segment.line.id)] : undefined;
    return { text: segment.raw.join('\n').replace(/\s+$/, ''), ...(at === undefined ? {} : { at }) };
  }).filter(part => part.text);
  return parts.some(part => part.at !== undefined) ? parts : undefined;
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

/** The message ids in the bridge's answer to a sent input ("✓ … #39", or "✓ … #39 #40" when the send made several messages). */
export function sentAnswerIds(text: string): number[] | undefined {
  const match = /^✓[^\n]*?((?:#\d{1,15}[ \t]*)+)$/u.exec(text.trim());
  return match ? match[1].trim().split(/[ \t]+/).map(id => Number(id.slice(1))) : undefined;
}

/** The last message id in the bridge's answer to a sent input ("✓ … #39"). */
export function sentAnswerId(text: string): number | undefined {
  return sentAnswerIds(text)?.at(-1);
}

type Row = Readonly<{ role: string; text: string; displayKind?: string; refSeq?: number; attachments?: readonly unknown[]; files?: readonly ExternalFile[] }>;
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
 * The input row stays and gets `sentId` (the first id when the send made several messages); the answer
 * and the returned lines of every listed id are not shown, also when they carry attachments or files.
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
      const input = waiting.shift(), ids = sentAnswerIds(row.text);
      if (input !== undefined && ids && !ids.some(id => owner.has(id))) {
        sent.set(input, ids[0]); for (const id of ids) owner.set(id, input); hidden.set(index, input);
      }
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
    // A row made only of this input's echo goes, with its attachments and files: the input row shows them (2026-12-04).
    if (!text.trim() && row.refSeq !== undefined) { stand(row, owner.get(parts.find(part => !kept.includes(part))!.line!.id)!); return; }
    result.push(reuse(row, `text:${text}`, () => ({ ...row, text })));
  });
  return { rows: result, alias, merged };
}
