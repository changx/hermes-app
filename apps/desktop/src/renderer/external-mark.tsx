import { useEffect, useMemo, useState } from 'react';
import { externalMark, type ThreadExternal } from '../../../../packages/client/src/externalChat';
import { MessageIcon } from './message-toolbar';

/**
 * The plane on a bridged Session's row (docs/external-chat.md). When the bridge reports the chat's auto-reply
 * state, a small badge on the plane shows it: green = on, amber = paused, hollow = off.
 */
export function ExternalThreadMark({ external }: { external: ThreadExternal }) {
  const auto = external.auto_reply;
  const [clock, setClock] = useState(0);
  const view = useMemo(() => externalMark(external, Date.now() / 1000), [external.source, auto?.state, auto?.paused_until, auto?.mode, auto?.modes, clock]);
  // A pause ends by time, without a new row: draw again at that moment.
  useEffect(() => {
    if (view.endsIn === undefined) return;
    const timer = setTimeout(() => setClock(value => value + 1), Math.min(view.endsIn * 1000 + 250, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [view]);
  return <span className={`thread-external${view.mode ? ` thread-external-auto thread-external-auto-${view.mode}` : ''}`} role="img" aria-label={view.label}>
    <MessageIcon name="plane" />{view.mode ? <span className="thread-external-badge" aria-hidden="true" /> : null}
  </span>;
}
