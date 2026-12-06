import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { EXTERNAL_MEMBERS_TTL_MS, filterMentionMembers, mentionTrigger, replaceMention, type ExternalMember } from '../../../../packages/client/src/mentions';

const EMPTY: readonly ExternalMember[] = [];
/** Only the active group main page calls this hook enabled. The SDK caches per connection + Thread. */
export function useMemberMentions(threadId: string | undefined, binding: string, enabled: boolean, text: string,
  input: RefObject<HTMLTextAreaElement | null>, onText: (value: string) => void) {
  const [loaded, setLoaded] = useState<{ scope: string; members: readonly ExternalMember[] }>();
  const scope = `${threadId}:${binding}`;
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  const [focused, setFocused] = useState(false), [dismissed, setDismissed] = useState('');
  const [choice, setChoice] = useState({ key: '', index: 0 });
  const listId = useId();
  useEffect(() => {
    if (!enabled || !threadId) return;
    let alive = true, timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      let members = EMPTY;
      try { members = await window.hermesDesktop.externalMembers(threadId); } catch { /* Optional, silent. */ }
      if (alive) {
        setLoaded({ scope, members });
        timer = setTimeout(() => void refresh(), EXTERNAL_MEMBERS_TTL_MS);
      }
    };
    void refresh();
    return () => { alive = false; clearTimeout(timer); };
  }, [scope, enabled]);
  const members = enabled && loaded?.scope === scope ? loaded.members : EMPTY;
  const trigger = focused ? mentionTrigger(text, selection.start, selection.end) : undefined;
  const key = JSON.stringify([scope, text, selection.start, selection.end]);
  useEffect(() => { setDismissed(current => current === key ? current : ''); }, [key]);
  const rows = trigger && dismissed !== key ? filterMentionMembers(members, trigger.query) : EMPTY;
  const choiceKey = `${key}:${rows.map(row => row.id).join(',')}`;
  const index = choice.key === choiceKey ? Math.min(choice.index, rows.length - 1) : 0;
  const pendingCaret = useRef<{ text: string; caret: number } | undefined>(undefined);
  useLayoutEffect(() => {
    const pending = pendingCaret.current; pendingCaret.current = undefined;
    if (!pending || pending.text !== text || !enabled) return;
    input.current?.focus({ preventScroll: true }); input.current?.setSelectionRange(pending.caret, pending.caret);
  }, [text, enabled]);
  const syncSelection = () => {
    const field = input.current;
    if (field) setSelection({ start: field.selectionStart, end: field.selectionEnd });
  };
  const pick = (member: ExternalMember) => {
    if (!trigger) return;
    const next = replaceMention(text, trigger, member);
    if (!next) return;
    pendingCaret.current = next;
    onText(next.text);
    setSelection({ start: next.caret, end: next.caret });
    setDismissed(JSON.stringify([scope, next.text, next.caret, next.caret]));
  };
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!rows.length) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      setChoice({ key: choiceKey, index: (index + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length });
    } else if (event.key === 'Enter' || event.key === 'Tab') pick(rows[index]);
    else if (event.key === 'Escape') setDismissed(key);
    else return false;
    event.preventDefault(); return true;
  };
  return {
    keyDown, syncSelection,
    onFocus: () => { setFocused(true); syncSelection(); }, onBlur: () => setFocused(false),
    controls: rows.length ? listId : undefined,
    activeDescendant: rows.length ? `${listId}-${rows[index].id}` : undefined,
    menu: rows.length ? <div className="mention-menu" role="listbox" aria-label="Group members" id={listId}>
      {rows.map((member, i) => <button type="button" role="option" aria-selected={i === index} id={`${listId}-${member.id}`} key={member.id}
        onMouseDown={event => event.preventDefault()} onMouseEnter={() => setChoice({ key: choiceKey, index: i })} onClick={() => pick(member)}>
        <span className="mention-name">{member.name}</span>{member.username && <span className="mention-username">@{member.username}</span>}
      </button>)}
    </div> : null,
  };
}
