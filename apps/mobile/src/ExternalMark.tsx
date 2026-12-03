import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { SymbolView } from 'expo-symbols';
import { autoReplySwitch, type ExternalAutoReply } from '../../../packages/client/src/externalChat';

/** The plane colour of a bridged session (docs/external-chat.md). */
export const EXTERNAL_COLOR = '#229ED9';

/**
 * Small plane on a session row or in the composer: what is typed in this session goes to an outside chat.
 * With `auto` (session lists), a badge on the plane shows the chat's auto-reply state: green = on, amber = paused, hollow = off.
 */
export function ExternalMark({ label, size = 13, auto }: { /** Screen reader text, for example "Telegram chat"; none when the text beside it says it. */ label?: string; size?: number;
  /** The chat's auto-reply state, when the bridge reports it. */ auto?: ExternalAutoReply }) {
  const [clock, setClock] = useState(0);
  const view = useMemo(() => auto ? autoReplySwitch(auto, Date.now() / 1000) : undefined, [auto?.state, auto?.paused_until, auto?.mode, JSON.stringify(auto?.modes ?? null), clock]);
  // A pause ends by time, without a new row: draw again at that moment.
  useEffect(() => {
    if (view?.endsIn === undefined) return;
    const timer = setTimeout(() => setClock(value => value + 1), Math.min(view.endsIn * 1000 + 250, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [view]);
  return <View testID="external-mark" accessible={!!label} accessibilityRole={label ? 'image' : undefined} accessibilityLabel={label}
    accessibilityElementsHidden={!label} importantForAccessibility={label ? 'auto' : 'no-hide-descendants'} style={[s.mark, { width: size + 1, height: size + 1 }, !!view && s.withBadge]}>
    <SymbolView name={{ ios: 'paperplane.fill', android: 'send' }} size={size} tintColor={EXTERNAL_COLOR} fallback={<View style={s.fallback} />} />
    {!!view && <View testID={`external-mark-auto-${view.mode}`} style={[s.badge, view.mode === 'paused' && s.badgePaused, view.mode === 'off' && s.badgeOff]} />}
  </View>;
}
const s = StyleSheet.create({ mark: { alignItems: 'center', justifyContent: 'center' }, fallback: { width: 8, height: 8, borderRadius: 4, backgroundColor: EXTERNAL_COLOR },
  withBadge: { marginRight: 2 },
  badge: { position: 'absolute', right: -4, bottom: -2, width: 7, height: 7, borderRadius: 4, backgroundColor: '#238636' },
  badgePaused: { backgroundColor: '#b7791f' },
  badgeOff: { backgroundColor: '#ffffff', borderWidth: 1.5, borderColor: '#8a94a3' } });
