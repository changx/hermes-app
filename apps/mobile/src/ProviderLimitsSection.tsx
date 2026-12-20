import React, { useEffect, useState } from 'react';
import { accountStateText, providerUsagePending, resetText, usedPercent, type ProviderUsage, type UsageWindow } from '../../../packages/client/src/providerUsage';
import type { HermesClient } from '../../../packages/client/src/index';
import { SettingsSection, SettingsValueRow } from './SettingsUI';

/** A provider without a reading yet (for example after a Gateway start) is read once more after this delay. */
export const PENDING_RETRY_MS = 5_000;

type Row = Readonly<{ key: string; title: string; detail?: string; value: string; label: string }>;

const windowRow = (key: string, title: string, window: UsageWindow, now: number): Row => {
  const percent = usedPercent(window), reset = resetText(window.resetsAt, now);
  const detail = [window.scope === 'model' ? 'Some models' : '', reset].filter(Boolean).join(' · ') || undefined;
  return { key, title, detail, value: `${percent}%`, label: [`${title}, ${percent}% used`, reset].filter(Boolean).join('. ') };
};

/** One row per window; the default provider first; a provider without windows gets one "No data" row. */
export function providerLimitRows(usage: ProviderUsage, now = Date.now()): Row[] {
  const rows: Row[] = [];
  const providers = [...usage.providers].sort((a, b) => Number(b.id === usage.provider) - Number(a.id === usage.provider));
  for (const provider of providers) {
    for (const window of provider.windows) rows.push(windowRow(`${provider.id}\n${window.label}`, `${provider.name} · ${window.label}`, window, now));
    provider.accounts.forEach((account, index) => {
      const name = `${provider.name} · ${account.label ?? `Account ${index + 1}`}`;
      if (!account.windows.length || account.state !== 'ready') {
        const reset = account.state === 'limited' ? resetText(account.resetsAt, now) : '';
        rows.push({ key: `${provider.id}\n${index}`, title: name, detail: reset || undefined, value: accountStateText[account.state], label: [`${name}, ${accountStateText[account.state]}`, reset].filter(Boolean).join('. ') });
      }
      for (const window of account.windows) rows.push(windowRow(`${provider.id}\n${index}\n${window.label}`, `${name} · ${window.label}`, window, now));
    });
    if (!provider.windows.length && !provider.accounts.length) rows.push({ key: provider.id, title: provider.name, value: 'No data',
      label: `${provider.name}, ${provider.pending ? 'no current usage data' : 'does not report usage limits'}` });
  }
  return rows;
}

/**
 * Session options section "Usage limits": the subscription and quota windows of every provider of the
 * connection (docs/provider-usage.md). Read when the page opens; hidden without the capability, after a
 * failed read, or when no provider reports a window.
 */
export function ProviderLimitsSection({ client }: { client?: HermesClient }) {
  const [usage, setUsage] = useState<ProviderUsage>();
  useEffect(() => {
    if (!client?.supportsProviderUsage) return;
    let live = true, timer: ReturnType<typeof setTimeout> | undefined;
    const read = (again: boolean) => client.providerUsage().then(value => {
      if (!live || !value) return;
      setUsage(value);
      if (again && providerUsagePending(value)) timer = setTimeout(() => { void read(false); }, PENDING_RETRY_MS);
    }, () => {});
    void read(true);
    return () => { live = false; if (timer) clearTimeout(timer); };
  }, [client]);
  if (!usage || !usage.providers.some(row => row.windows.length || row.accounts.length)) return null;
  return <SettingsSection title="Usage limits">
    {providerLimitRows(usage).map((row, index) => <SettingsValueRow key={row.key} first={index === 0} title={row.title} detail={row.detail} value={row.value} label={row.label} />)}
  </SettingsSection>;
}
