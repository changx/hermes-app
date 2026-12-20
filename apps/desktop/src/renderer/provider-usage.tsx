import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { accountStateText, providerUsagePending, providerUsageSummary, resetText, usedPercent, type ProviderUsageRow, type UsageWindow } from '../../../../packages/client/src/providerUsage';
import type { DesktopProviderUsage } from '../shared/desktop-api';

/**
 * Usage limits of every provider of a connection (docs/provider-usage.md), for the Session status bar.
 *
 * The server reads the provider APIs in the background and answers from its cache, so a reading
 * is cheap. One reading per connection and version (the Session's last message time; not while
 * it runs), kept at most USAGE_TTL_MS. When a provider has no reading yet (`pending`, for example
 * after a Gateway start) the page reads once more after PENDING_RETRY_MS.
 */
export const USAGE_TTL_MS = 60_000;
export const PENDING_RETRY_MS = 5_000;
type Entry = { version: string; at: number; usage: DesktopProviderUsage | null };
const cache = new Map<string, Entry>();
const pending = new Map<string, Promise<DesktopProviderUsage | null>>();

function fresh(key: string, version: string): Entry | undefined {
  const entry = cache.get(key);
  return entry && entry.version === version && Date.now() - entry.at < USAGE_TTL_MS ? entry : undefined;
}

/** Reads the usage once per connection and version; a failed read gives null. */
export function readProviderUsage(key: string, threadId: string, version: string): Promise<DesktopProviderUsage | null> {
  const entry = fresh(key, version);
  if (entry) return Promise.resolve(entry.usage);
  const id = `${key}\n${version}`, running = pending.get(id);
  if (running) return running;
  const read = (window.hermesDesktop?.providerUsage?.(threadId) ?? Promise.resolve(null))
    .catch(() => null)
    .then(usage => { cache.set(key, { version, at: Date.now(), usage }); return usage; })
    .finally(() => pending.delete(id));
  pending.set(id, read);
  return read;
}

/** The latest known usage of the connection of `threadId`; a previous reading shows until the new one arrives. */
export function useProviderUsage(key: string | undefined, threadId: string | undefined, running: boolean, lastMessageAt?: number): DesktopProviderUsage | null | undefined {
  const [state, setState] = useState<{ key?: string; usage?: DesktopProviderUsage | null }>({});
  const base = !key || !threadId ? undefined : !running ? `idle:${lastMessageAt ?? 0}` : cache.has(key) ? undefined : 'running';
  const [retry, setRetry] = useState<string | undefined>();
  const version = base && retry === base ? `${base}:retry` : base;
  useEffect(() => {
    if (!key || !threadId || !version) return;
    let live = true, timer: ReturnType<typeof setTimeout> | undefined;
    void readProviderUsage(key, threadId, version).then(usage => {
      if (!live) return;
      setState({ key, usage });
      if (usage && providerUsagePending(usage) && !version.endsWith(':retry')) timer = setTimeout(() => { if (live) setRetry(base); }, PENDING_RETRY_MS);
    });
    return () => { live = false; if (timer) clearTimeout(timer); };
  }, [key, threadId, version, base]);
  if (!key) return undefined;
  return state.key === key ? state.usage : cache.get(key)?.usage;
}

/** Short text for the status bar: "Anthropic 44%". */
export const providerUsageText = (usage: DesktopProviderUsage): string | undefined => {
  const summary = providerUsageSummary(usage);
  return summary && `${summary.name} ${usedPercent(summary.window)}%`;
};

const windowLine = (window: UsageWindow, now: number): string =>
  [`${window.label}: ${usedPercent(window)}% used`, resetText(window.resetsAt, now)].filter(Boolean).join('. ');

/** Tooltip and accessible name of the status bar button. */
export const providerUsageDescription = (usage: DesktopProviderUsage, now = Date.now()): string => {
  const summary = providerUsageSummary(usage);
  return `${summary ? `${summary.name}, ${windowLine(summary.window, now)}. ` : ''}Show usage limits of every provider.`;
};

/** True when at least one provider has a window to show. */
export const hasProviderLimits = (usage: DesktopProviderUsage): boolean =>
  usage.providers.some(row => row.windows.length > 0 || row.accounts.length > 0);

function WindowRow({ window, now }: { window: UsageWindow; now: number }) {
  const percent = usedPercent(window), reset = resetText(window.resetsAt, now);
  return <li className="limits-window">
    <div className="limits-window-head"><span className="limits-window-label">{window.label}{window.scope === 'model' ? ' (some models)' : ''}</span>
      <span className="limits-window-value">{percent}% used</span></div>
    <div className={`limits-bar${percent >= 90 ? ' limits-bar-high' : ''}`} role="meter" aria-label={window.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <span style={{ width: `${percent}%` }} /></div>
    {reset && <div className="limits-window-reset">{reset}</div>}
  </li>;
}

function ProviderSection({ row, current, now }: { row: ProviderUsageRow; current: boolean; now: number }) {
  return <section className="limits-provider" aria-label={row.name}>
    <h3>{row.name}{current && <span className="limits-default">Default</span>}</h3>
    {row.windows.length > 0 && <ul className="limits-windows">{row.windows.map(window => <WindowRow key={window.label} window={window} now={now} />)}</ul>}
    {row.accounts.map((account, index) => <div key={index} className="limits-account">
      <div className="limits-account-head"><span>{account.label ?? `Account ${index + 1}`}</span><span className="limits-account-state">{accountStateText[account.state]}</span></div>
      {account.windows.length > 0 && <ul className="limits-windows">{account.windows.map(window => <WindowRow key={window.label} window={window} now={now} />)}</ul>}
      {account.state === 'limited' && account.resetsAt !== null && <div className="limits-window-reset">{resetText(account.resetsAt, now)}</div>}
    </div>)}
    {!row.windows.length && !row.accounts.length && <p className="limits-none">{row.pending ? 'No current usage data. Hermes is reading it.' : 'This provider does not report usage limits.'}</p>}
  </section>;
}

/** Every provider of the connection with its windows. */
export function ProviderLimitsDialog({ usage, close }: { usage: DesktopProviderUsage; close: () => void }) {
  const now = Date.now();
  const rows = [...usage.providers].sort((a, b) => Number(b.id === usage.provider) - Number(a.id === usage.provider));
  return createPortal(<div className="modal-backdrop" role="presentation" onMouseDown={close}>
    <div className="editor-dialog limits-dialog" role="dialog" aria-modal="true" aria-label="Usage limits" onMouseDown={event => event.stopPropagation()}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); close(); } }}>
      <h2>Usage limits</h2>
      <p className="model-dialog-hint">Limits of each provider account of this connection. Updated after each turn.</p>
      <div className="limits-list">{rows.map(row => <ProviderSection key={row.id} row={row} current={row.id === usage.provider} now={now} />)}</div>
      <div className="dialog-actions"><button type="button" className="secondary" autoFocus onClick={close}>Close</button></div>
    </div>
  </div>, document.body);
}

/** Status bar button: the default provider's most used window; opens every provider. Nothing without data. */
export function ProviderLimits({ connectionKey, threadId, running, lastMessageAt }: { connectionKey?: string; threadId?: string; running: boolean; lastMessageAt?: number }) {
  const usage = useProviderUsage(connectionKey, threadId, running, lastMessageAt);
  const [open, setOpen] = useState(false);
  if (!usage || !hasProviderLimits(usage)) return null;
  const description = providerUsageDescription(usage);
  return <>
    <button type="button" className="status-limits" aria-haspopup="dialog" aria-label={description} data-tooltip={description} onClick={() => setOpen(true)}>
      {providerUsageText(usage) ?? 'Limits'}</button>
    {open && <ProviderLimitsDialog usage={usage} close={() => setOpen(false)} />}
  </>;
}

/** Test hook: forget every reading. */
export const clearProviderUsage = (): void => { cache.clear(); pending.clear(); };
