import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActionSheetIOS, Alert, Platform, Pressable, StyleSheet, View } from 'react-native';
import { Text } from './FontSize';
import { autoReplySwitch, type AutoReplyChoice, type ExternalAutoReply } from '../../../packages/client/src/externalChat';

/**
 * The auto-reply switch of a bridged session (docs/external-chat.md): it shows the bridge's state (on, off or paused)
 * and a press asks the bridge to switch. The state shown always comes from the session row, never from the press.
 * When the bridge offers reply modes, a press opens a menu of them instead (iOS action sheet; Android alert).
 */
export function AutoReplyButton({ auto, disabled, onSwitch }: { auto: ExternalAutoReply; /** Offline: shown, not usable. */ disabled?: boolean;
  /** Ask for on (also ends a pause), off, or a reply mode by its id. A rejection means the state did not change. */ onSwitch(choice: boolean | string): Promise<void> }) {
  const key = `${auto.state}:${auto.paused_until ?? ''}:${auto.mode ?? ''}:${auto.modes?.map(m => `${m.id}=${m.label}`).join(',') ?? ''}`;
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
  const ask = (choice: boolean | string) => {
    setWaiting(key);
    const release = (after: number) => setTimeout(() => { if (mounted.current) setWaiting(value => value === key ? '' : value); }, after);
    void onSwitch(choice).then(() => release(4000), () => release(0));
  };
  const press = () => {
    if (waiting) return;
    if (view.choices) chooseMode(view.choices, view.mode === 'paused', id => { if (mounted.current) ask(id); });
    else ask(view.next === 'on');
  };
  const off = view.mode === 'off';
  return <Pressable testID="auto-reply-button" accessibilityRole={view.choices ? 'button' : 'switch'} accessibilityState={{ ...(view.choices ? {} : { checked: view.mode === 'on' ? true : off ? false : 'mixed' }), disabled: !!disabled || !!waiting, busy: !!waiting }}
    accessibilityLabel={view.until ? `${view.label} ${view.until}` : view.label} accessibilityHint={`Tap to ${view.action}.`} hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }} disabled={!!disabled || !!waiting} onPress={press}
    style={({ pressed }) => [s.button, pressed && s.pressed, (!!disabled || !!waiting) && s.waiting]}>
    <View style={[s.dot, view.mode === 'paused' && s.dotPaused, off && s.dotOff]} />
    <Text numberOfLines={1} style={[s.label, off && s.labelOff]}>{view.label}</Text>
  </Pressable>;
}
/**
 * The reply-mode menu. iOS: an action sheet with every mode, the current one marked. Android: an alert holds at most three
 * buttons, so it lists the other modes (and, while paused, the current one first, because choosing it resumes).
 */
function chooseMode(choices: readonly AutoReplyChoice[], paused: boolean, pick: (id: string) => void) {
  const title = 'Auto-reply';
  if (Platform.OS === 'ios') {
    const names = choices.map(c => `${c.current ? '✓ ' : ''}${c.label}`);
    ActionSheetIOS.showActionSheetWithOptions({ title, options: [...names, 'Cancel'], cancelButtonIndex: names.length },
      index => { if (index < choices.length) pick(choices[index].id); });
    return;
  }
  const list = [...(paused ? choices.filter(c => c.current) : []), ...choices.filter(c => !c.current)].slice(0, 3);
  Alert.alert(title, undefined, list.map(c => ({ text: c.current ? `Resume: ${c.label}` : c.label, onPress: () => pick(c.id) })), { cancelable: true });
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
