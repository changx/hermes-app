import React from 'react';
import { StyleSheet, View } from 'react-native';
import { SymbolView } from 'expo-symbols';

/** The plane colour of a bridged session (docs/external-chat.md). */
export const EXTERNAL_COLOR = '#229ED9';

/** Small plane on a session row or in the composer: what is typed in this session goes to an outside chat. */
export function ExternalMark({ label, size = 13 }: { /** Screen reader text, for example "Telegram chat"; none when the text beside it says it. */ label?: string; size?: number }) {
  return <View testID="external-mark" accessible={!!label} accessibilityRole={label ? 'image' : undefined} accessibilityLabel={label}
    accessibilityElementsHidden={!label} importantForAccessibility={label ? 'auto' : 'no-hide-descendants'} style={[s.mark, { width: size + 1, height: size + 1 }]}>
    <SymbolView name={{ ios: 'paperplane.fill', android: 'send' }} size={size} tintColor={EXTERNAL_COLOR} fallback={<View style={s.fallback} />} />
  </View>;
}
const s = StyleSheet.create({ mark: { alignItems: 'center', justifyContent: 'center' }, fallback: { width: 8, height: 8, borderRadius: 4, backgroundColor: EXTERNAL_COLOR } });
