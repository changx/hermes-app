import { useEffect, useRef, useState } from 'react';
import { externalActionFailure, externalActionView, externalActionVersion, type ExternalAction } from '../../../../packages/client/src/externalChat';

type RunAction = (command: string) => Promise<string | undefined>;
const runAction: RunAction = command => window.hermesDesktop.runExternalAction(command);

/**
 * The buttons of an external message (plugin `external_message_actions`), for example Send to Telegram and Dismiss on a
 * suggested reply of tg-userbot assist mode. A press submits the declared command hidden; the bridge sets the new state.
 */
export function ExternalMessageActions({ actions, disabled, onRun = runAction }: { actions?: readonly ExternalAction[]; disabled?: boolean; onRun?: RunAction }) {
  // One press at a time per message: Send and Dismiss of the same suggestion must not race.
  // The ref guards presses in the same tick; the state draws the other buttons disabled.
  const [busyKey, setBusyKey] = useState<string>(), owner = useRef<string | undefined>(undefined);
  if (!actions?.length) return null;
  const claim = (key: string, busy: boolean): boolean => {
    if (busy) { if (owner.current !== undefined && owner.current !== key) return false; owner.current = key; setBusyKey(key); return true; }
    if (owner.current === key) { owner.current = undefined; setBusyKey(undefined); }
    return true;
  };
  return <div className="external-actions" role="group" aria-label="Message actions">
    {actions.map(action => <ExternalActionButton key={action.key} action={action} disabled={disabled || (busyKey !== undefined && busyKey !== action.key)}
      onRun={onRun} onBusy={busy => claim(action.key, busy)} />)}
  </div>;
}

function ExternalActionButton({ action, disabled, onRun, onBusy }: { action: ExternalAction; disabled?: boolean; onRun: RunAction; onBusy: (busy: boolean) => boolean }) {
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
  if (view.kind === 'note') return <span className="external-action-note" data-action-key={action.key} data-action-state={action.state}>{view.note}</span>;
  return <span className="external-action" data-action-key={action.key} data-action-state={view.busy ? 'running' : action.state}>
    <button type="button" className={`external-action-button${action.style === 'primary' ? ' external-action-primary' : ''}`} disabled={disabled || view.busy}
      aria-busy={view.busy} onClick={press}>
      {view.busy && <span className="conversation-loading-spinner" aria-hidden="true" />}{action.label}
    </button>
    {view.note && <span className={`external-action-note${view.failed ? ' external-action-error' : ''}`} role={view.failed ? 'alert' : undefined}>{view.note}</span>}
  </span>;
}
