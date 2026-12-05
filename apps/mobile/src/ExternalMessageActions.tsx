import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { Text } from './FontSize';
import { externalActionFailure, externalActionView, externalActionVersion, type ExternalAction } from '../../../packages/client/src/externalChat';

type RunAction = (command: string) => Promise<string | undefined>;

/**
 * The buttons of an external message (plugin `external_message_actions`), for example Send to Telegram and Dismiss on a
 * suggested reply of tg-userbot assist mode. A press submits the declared command hidden; the bridge sets the new state.
 * One press at a time per message, so Send and Dismiss of the same suggestion never race.
 */
export function ExternalMessageActions({ actions, disabled, onRun }: { actions?: readonly ExternalAction[]; disabled?: boolean; onRun: RunAction }) {
  const [busyKey, setBusyKey] = useState<string>(), owner = useRef<string | undefined>(undefined);
  if (!actions?.length) return null;
  const claim = (key: string, busy: boolean): boolean => {
    if (busy) { if (owner.current !== undefined && owner.current !== key) return false; owner.current = key; setBusyKey(key); return true; }
    if (owner.current === key) { owner.current = undefined; setBusyKey(undefined); }
    return true;
  };
  return <View testID="external-actions" style={s.row}>
    {actions.map(action => <ActionButton key={action.key} action={action} disabled={disabled || (busyKey !== undefined && busyKey !== action.key)}
      onRun={onRun} onBusy={busy => claim(action.key, busy)} />)}
  </View>;
}

function ActionButton({ action, disabled, onRun, onBusy }: { action: ExternalAction; disabled?: boolean; onRun: RunAction; onBusy: (busy: boolean) => boolean }) {
  const version = externalActionVersion(action);
  const [feedback, setFeedback] = useState<{ version: string; pending?: boolean; error?: string }>();
  const current = useRef(version), asking = useRef(false), alive = useRef(true), attempt = useRef(0);
  current.current = version;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // A new server state ends this device's wait and error.
  useEffect(() => { ++attempt.current; asking.current = false; setFeedback(undefined); onBusy(false); }, [version]);
  const local = feedback?.version === version ? feedback : undefined;
  const view = externalActionView(action, local?.pending, local?.error);
  const press = () => {
    if (disabled || asking.current || view.kind !== 'button' || view.busy || !onBusy(true)) return;
    asking.current = true;
    const token = ++attempt.current;
    setFeedback({ version, pending: true });
    const finish = (error?: string) => {
      if (!alive.current || current.current !== version || attempt.current !== token) return;
      // Success waits for the state from the server, not for the receipt alone.
      if (error) { asking.current = false; onBusy(false); setFeedback({ version, error }); }
    };
    void onRun(action.command).then(finish, error => finish(externalActionFailure(error)));
  };
  if (view.kind === 'none') return null;
  if (view.kind === 'note') return <Text testID={`external-action-${action.key}`} style={s.note}>{view.note}</Text>;
  const primary = action.style === 'primary', off = !!disabled || view.busy;
  return <View testID={`external-action-${action.key}`} style={s.item}>
    <Pressable testID={`external-action-button-${action.key}`} accessibilityRole="button" accessibilityLabel={action.label}
      accessibilityState={{ disabled: off, busy: view.busy }} disabled={off} onPress={press} hitSlop={4}
      style={({ pressed }) => [s.button, primary && s.primary, pressed && (primary ? s.primaryPressed : s.pressed), off && s.disabled]}>
      {view.busy && <ActivityIndicator size="small" color={primary ? '#ffffff' : '#607187'} />}
      <Text style={[s.label, primary && s.primaryLabel]}>{action.label}</Text>
    </Pressable>
    {!!view.note && <Text accessibilityRole={view.failed ? 'alert' : undefined} accessibilityLiveRegion="polite" style={[s.note, view.failed && s.error]}>{view.note}</Text>}
  </View>;
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 8, marginBottom: 4 },
  item: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  button: { minHeight: 36, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: '#c3cedc', borderRadius: 9, backgroundColor: '#ffffff' },
  primary: { borderColor: '#229ED9', backgroundColor: '#229ED9' },
  pressed: { backgroundColor: '#ebe8df' },
  primaryPressed: { backgroundColor: '#1b8ac0' },
  disabled: { opacity: 0.55 },
  label: { fontSize: 14, color: '#2b4e81', fontWeight: '600' },
  primaryLabel: { color: '#ffffff' },
  note: { fontSize: 13, color: '#607187', flexShrink: 1 },
  error: { color: '#b42318' },
});
