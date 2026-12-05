import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from './FontSize';

/** Assist mode (docs/external-chat.md): suggested replies wait in a side chat; a press opens it. */
export function SuggestionButton({ label, onOpen }: { label: string; onOpen(): void }) {
  return <Pressable testID="suggestion-button" accessibilityRole="button" accessibilityLabel={label} accessibilityHint="Opens the suggested reply in its side chat."
    hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }} onPress={onOpen} style={({ pressed }) => [s.button, pressed && s.pressed]}>
    <View style={s.dot} />
    <Text numberOfLines={1} style={s.label}>{label}</Text>
  </Pressable>;
}

const s = StyleSheet.create({
  button: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 9, paddingVertical: 3, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth, borderColor: '#b9d3f5', backgroundColor: '#eef5ff' },
  pressed: { backgroundColor: '#e1edfd' },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#4DA3FF' },
  label: { color: '#1f5fae', fontSize: 12, fontWeight: '600' },
});
