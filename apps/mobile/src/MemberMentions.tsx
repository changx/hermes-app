import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet } from 'react-native';
import { Text } from './FontSize';
import { EXTERNAL_MEMBERS_TTL_MS, filterMentionMembers, mentionTrigger, replaceMention, type ExternalMember } from '../../../packages/client/src/mentions';

const EMPTY: readonly ExternalMember[] = [];
export type LoadMentionMembers = () => Promise<readonly ExternalMember[]>;
/** The caller only supplies a loader for a capable bridged group main Thread. No loading/error UI. */
export function useMemberMentions(scope: string, text: string, onText: (value: string) => void,
  load: LoadMentionMembers | undefined, active: boolean, focused: boolean) {
  const [loaded, setLoaded] = useState<{ scope: string; load: LoadMentionMembers; members: readonly ExternalMember[] }>();
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  // Only force the native caret for an insertion. Ordinary typing/selection stays native-controlled.
  const [insertion, setInsertion] = useState<{ text: string; caret: number }>();
  const [dismissed, setDismissed] = useState('');
  useEffect(() => {
    if (!load || !active) return;
    let alive = true, timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      let members = EMPTY;
      try { members = await load(); } catch { /* Optional, silent. */ }
      if (alive) {
        setLoaded({ scope, load, members });
        timer = setTimeout(() => void refresh(), EXTERNAL_MEMBERS_TTL_MS);
      }
    };
    void refresh();
    return () => { alive = false; clearTimeout(timer); };
  }, [load, active, scope]);
  const members = active && load && loaded?.scope === scope && loaded.load === load ? loaded.members : EMPTY;
  const trigger = focused ? mentionTrigger(text, selection.start, selection.end) : undefined;
  const key = JSON.stringify([scope, text, selection.start, selection.end]);
  useEffect(() => { setDismissed(current => current === key ? current : ''); }, [key]);
  const rows = trigger && dismissed !== key ? filterMentionMembers(members, trigger.query) : EMPTY;
  const pick = (member: ExternalMember) => {
    if (!trigger) return;
    const next = replaceMention(text, trigger, member);
    if (!next) return;
    setSelection({ start: next.caret, end: next.caret }); setInsertion(next);
    setDismissed(JSON.stringify([scope, next.text, next.caret, next.caret]));
    onText(next.text);
  };
  return {
    onText: (value: string) => {
      // Native onSelectionChange can arrive after onChangeText. Infer this edit's caret until it does.
      const caret = Math.max(0, Math.min(value.length, selection.end + value.length - text.length));
      setSelection({ start: caret, end: caret }); setInsertion(undefined); onText(value);
    },
    onSelection: (value: { start: number; end: number }) => {
      // iOS may report the old selection while the controlled text/selection commit is in flight.
      if (insertion?.text === text && (value.start !== insertion.caret || value.end !== insertion.caret)) return;
      setSelection(value); setInsertion(undefined);
    },
    selection: insertion?.text === text ? { start: insertion.caret, end: insertion.caret } : undefined,
    menu: rows.length ? <ScrollView testID="mention-menu" accessibilityLabel="Group members" style={s.menu} keyboardShouldPersistTaps="always" nestedScrollEnabled>
      {rows.map(member => <Pressable key={member.id} testID={`mention-${member.id}`} accessibilityRole="button"
        accessibilityLabel={`${member.name}${member.username ? `, @${member.username}` : ''}`} onPress={() => pick(member)}
        style={({ pressed }) => [s.row, pressed && s.pressed]}>
        <Text numberOfLines={1} style={s.name}>{member.name}</Text>{member.username && <Text numberOfLines={1} style={s.username}>@{member.username}</Text>}
      </Pressable>)}
    </ScrollView> : null,
  };
}

const s = StyleSheet.create({
  menu: { maxHeight: 232, marginHorizontal: 12, marginTop: 4, marginBottom: 2, borderWidth: StyleSheet.hairlineWidth, borderColor: '#e3e9f0', borderRadius: 12, backgroundColor: '#fff' },
  row: { minHeight: 42, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9, paddingHorizontal: 12 },
  pressed: { backgroundColor: '#eef5ff' },
  name: { fontSize: 14, color: '#1f2329', flexShrink: 1 },
  username: { fontSize: 13, color: '#607187', flexShrink: 1 },
});
