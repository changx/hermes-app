import React from 'react';
import { StyleSheet, View } from 'react-native';

/**
 * Session status marks. The two marks differ by shape, not only by color, so
 * they stay apart for any color vision and on the light row background:
 * running is a green ring, a completed unread result is a solid blue dot.
 */
export const RunningMark = () => <View style={s.ring} />;
export const UnreadDot = () => <View style={s.dot} />;

const s = StyleSheet.create({
  ring: { width: 9, height: 9, borderRadius: 5, borderWidth: 2, borderColor: '#238636' },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#2f81f7' },
});
