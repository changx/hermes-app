import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from './FontSize';
import { autoReplySwitch, type ExternalAutoReply } from '../../../packages/client/src/externalChat';

/**
 * The auto-reply switch of a bridged session (docs/external-chat.md): it shows the bridge's state (on, off or paused)
 * and a press asks the bridge to switch. The state shown always comes from the session row, never from the press.
 */
export function AutoReplyButton({ auto, disabled, onSwitch }: { auto: ExternalAutoReply; /** Offline: shown, not usable. */ disabled?: boolean;
  /** Ask for on (also ends a pause) or off. A rejection means the state did not change. */ onSwitch(on: boolean): Promise<void> }) {
  const key = `${auto.state}:${auto.paused_until ?? ''}`;
  const [clock, setClock] = useState(0);
  const view = useMemo(() => autoReplySwitch(auto, Date.now() / 1000), [key, clock]);
  // A pause ends by time, without a new row: draw again at that moment.
  useEffect(() => {
    if (view.endsIn === undefined) return;
    const timer = setTimeout(() => setClock(value => value + 1), Math.min(view.endsIn * 1000 + 250, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [view]);
  // After a press the button waits for the new state on the session row (at most a few seconds).
  const [waiting, setWaiting] = useState('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (waiting && waiting !== key) setWaiting(''); }, [waiting, key]);
  const press = () => {
    if (waiting) return;
    setWaiting(key);
    const release = (after: number) => setTimeout(() => { if (mounted.current) setWaiting(value => value === key ? '' : value); }, after);
    void onSwitch(view.next === 'on').then(() => release(4000), () => release(0));
  };
  const off = view.mode === 'off';
  return <Pressable testID="auto-reply-button" accessibilityRole="switch" accessibilityState={{ checked: view.mode === 'on' ? true : off ? false : 'mixed', disabled: !!disabled || !!waiting, busy: !!waiting }}
    accessibilityLabel={view.until ? `${view.label} ${view.until}` : view.label} accessibilityHint={`Tap to ${view.action}.`} hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }} disabled={!!disabled || !!waiting} onPress={press}
    style={({ pressed }) => [s.button, pressed && s.pressed, (!!disabled || !!waiting) && s.waiting]}>
    <View style={[s.dot, view.mode === 'paused' && s.dotPaused, off && s.dotOff]} />
    <Text numberOfLines={1} style={[s.label, off && s.labelOff]}>{view.label}</Text>
  </Pressable>;
}
const s = StyleSheet.create({
  button: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 5, height: 22, paddingLeft: 7, paddingRight: 9, borderRadius: 11, borderWidth: StyleSheet.hairlineWidth, borderColor: '#c3cedc' },
  pressed: { backgroundColor: '#e9eef5' },
  waiting: { opacity: 0.55 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#238636' },
  dotPaused: { backgroundColor: '#b7791f' },
  dotOff: { backgroundColor: 'transparent', borderWidth: 1.5, borderColor: '#8a94a3' },
  label: { color: '#425874', fontSize: 12, fontWeight: '600' },
  labelOff: { color: '#8a94a0' },
});
