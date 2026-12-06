/** Group composer mentions (tg-userbot design §10.13 B). No platform dependencies. */
export type ExternalMember = Readonly<{ id: string; name: string; username: string | null; insert: string }>;
export type ExternalMembers = Readonly<{ members: readonly ExternalMember[]; updated_at: number | null }>;
export type MentionTrigger = Readonly<{ start: number; end: number; query: string }>;
export const EXTERNAL_MEMBERS_TTL_MS = 5 * 60 * 1000;
export const MENTION_ROW_LIMIT = 8;

/** Optional display data: discard bad/duplicate rows, never reorder or synthesize insert text. */
export function parseExternalMembers(value: unknown): ExternalMembers {
  const x = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const members: ExternalMember[] = [], ids = new Set<string>();
  if (Array.isArray(x.members)) for (const item of x.members.slice(0, 500)) {
    if (!item || typeof item !== 'object') continue;
    const { id, name, username, insert } = item as Record<string, unknown>;
    if (typeof id !== 'string' || !/^[0-9]{1,20}$/.test(id) || ids.has(id)) continue;
    if (typeof name !== 'string' || !name.trim() || name.length > 256 || /[\u0000-\u001f\u007f]/u.test(name)) continue;
    if (username !== null && (typeof username !== 'string' || !/^[A-Za-z0-9_]{1,32}$/.test(username))) continue;
    if (typeof insert !== 'string' || !insert.startsWith('@') || insert.length < 2 || insert.length > 257 || /[\u0000-\u001f\u007f\u2028\u2029]/u.test(insert)) continue;
    members.push({ id, name, username, insert }); ids.add(id);
  }
  return { members, updated_at: typeof x.updated_at === 'number' && Number.isFinite(x.updated_at) && x.updated_at >= 0 ? x.updated_at : null };
}

/** UTF-16 offsets, like textarea/TextInput selections. Spaces can complete a display name; a line break ends it. */
export function mentionTrigger(text: string, caret: number, selectionEnd = caret): MentionTrigger | undefined {
  if (!Number.isInteger(caret) || caret < 0 || caret > text.length || selectionEnd !== caret) return undefined;
  const match = /(?:^|\s)@([^@\r\n\u2028\u2029]*)$/u.exec(text.slice(0, caret));
  if (!match) return undefined;
  return { start: caret - match[1].length - 1, end: caret, query: match[1] };
}

/** Prefix matches first, then contains; server order remains intact inside each rank (and for an empty query). */
export function filterMentionMembers(members: readonly ExternalMember[], query: string): readonly ExternalMember[] {
  const q = query.toLowerCase(), prefix: ExternalMember[] = [], contains: ExternalMember[] = [];
  for (const member of members) {
    const values = [member.name.toLowerCase(), member.username?.toLowerCase() ?? ''];
    if (values.some(value => value.startsWith(q))) prefix.push(member);
    else if (values.some(value => value.includes(q))) contains.push(member);
  }
  return [...prefix, ...contains].slice(0, MENTION_ROW_LIMIT);
}

/** Replace only the active range, leaving reply prefixes/suffixes intact. A stale menu must not edit a newer draft. */
export function replaceMention(text: string, trigger: MentionTrigger, member: ExternalMember): Readonly<{ text: string; caret: number }> | undefined {
  const current = mentionTrigger(text, trigger.end);
  if (!current || current.start !== trigger.start || current.query !== trigger.query) return undefined;
  const insertion = member.insert + ' ';
  return { text: text.slice(0, trigger.start) + insertion + text.slice(trigger.end), caret: trigger.start + insertion.length };
}
