/**
 * Usage limits of every configured provider (plugin `GET /v1/provider-usage`, capability
 * `provider_usage`): the subscription or quota windows that Hermes core reads from each provider
 * (`agent.account_usage`), for example Claude's current session and current week or Codex's weekly
 * window.
 *
 * - `windows`: the windows of a provider with one account. `usedPercent` is 0–100.
 * - `accounts`: one row per account of a credential pool with two or more accounts.
 * - `pending`: the provider can report usage but the server has no current reading yet. Read again
 *   a few seconds later; after that, show it as "no usage data".
 * A provider without windows, accounts or `pending` cannot report usage (for example a custom endpoint).
 */
export type UsageWindow = Readonly<{ label: string; usedPercent: number; resetsAt: number | null; scope: 'account' | 'model' }>;
export type UsageAccountState = 'ready' | 'limited' | 'unknown' | 'unavailable';
export type UsageAccount = Readonly<{ label: string | null; state: UsageAccountState; resetsAt: number | null; windows: readonly UsageWindow[] }>;
export type ProviderUsageRow = Readonly<{ id: string; name: string; windows: readonly UsageWindow[]; accounts: readonly UsageAccount[]; pending: boolean }>;
/** `provider`: the profile's default provider ('' when unknown). */
export type ProviderUsage = Readonly<{ provider: string; providers: readonly ProviderUsageRow[] }>;

const STATES: readonly UsageAccountState[] = ['ready', 'limited', 'unknown', 'unavailable'];
const text = (value: unknown, limit = 100): string | undefined =>
  typeof value === 'string' && value.trim() && value.length <= limit ? value.trim() : undefined;
const time = (value: unknown): number | null | undefined => {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return undefined;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : undefined;
};

function parseWindows(value: unknown): UsageWindow[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const windows: UsageWindow[] = [];
  for (const item of value) {
    const row = item && typeof item === 'object' ? item as Record<string, unknown> : undefined;
    const label = text(row?.label), used = row?.used_percent, resetsAt = time(row?.resets_at);
    if (!label || typeof used !== 'number' || !Number.isFinite(used) || resetsAt === undefined) return undefined;
    windows.push({ label, usedPercent: Math.min(100, Math.max(0, used)), resetsAt, scope: row?.scope === 'model' ? 'model' : 'account' });
  }
  return windows;
}

function parseAccounts(value: unknown): UsageAccount[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const accounts: UsageAccount[] = [];
  for (const item of value) {
    const row = item && typeof item === 'object' ? item as Record<string, unknown> : undefined;
    const state = row?.state as UsageAccountState, windows = parseWindows(row?.windows), resetsAt = time(row?.resets_at);
    if (!row || !STATES.includes(state) || !windows || resetsAt === undefined) return undefined;
    accounts.push({ label: text(row.label, 60) ?? null, state, resetsAt, windows });
  }
  return accounts;
}

/** The provider usage from the response body, or undefined when the body does not match. */
export function parseProviderUsage(body: unknown): ProviderUsage | undefined {
  const value = body && typeof body === 'object' ? body as Record<string, unknown> : undefined;
  if (!value || !Array.isArray(value.providers)) return undefined;
  const providers: ProviderUsageRow[] = [];
  for (const item of value.providers) {
    const row = item && typeof item === 'object' ? item as Record<string, unknown> : undefined;
    const id = text(row?.id, 128), windows = parseWindows(row?.windows), accounts = parseAccounts(row?.accounts);
    if (!row || !id || !windows || !accounts) return undefined;
    providers.push({ id, name: text(row.name) ?? id, windows, accounts, pending: row.pending === true && !windows.length && !accounts.length });
  }
  return { provider: typeof value.provider === 'string' ? value.provider : '', providers };
}

/** True when one provider can report usage but the server has no reading yet. */
export const providerUsagePending = (usage: ProviderUsage): boolean => usage.providers.some(row => row.pending);

/** The most used window of a list, or undefined for none. */
const busiest = (windows: readonly UsageWindow[]): UsageWindow | undefined =>
  windows.reduce<UsageWindow | undefined>((top, window) => !top || window.usedPercent > top.usedPercent ? window : top, undefined);

/**
 * The window to show next to the Session's token usage: the most used window of the default
 * provider. In a pool, the account with the most room is the one Hermes can still use, so its
 * most used window counts. Undefined when the default provider has no window.
 */
export function providerUsageSummary(usage: ProviderUsage): Readonly<{ name: string; window: UsageWindow }> | undefined {
  const row = usage.providers.find(item => item.id === usage.provider);
  if (!row) return undefined;
  if (row.windows.length) { const window = busiest(row.windows); return window && { name: row.name, window }; }
  const windows = row.accounts.filter(account => account.state === 'ready' || account.state === 'limited')
    .map(account => busiest(account.windows)).filter((window): window is UsageWindow => !!window);
  const window = windows.reduce<UsageWindow | undefined>((low, item) => !low || item.usedPercent < low.usedPercent ? item : low, undefined);
  return window && { name: row.name, window };
}

/** Whole percent used, rounded down so that only a full window shows 100%. */
export const usedPercent = (window: UsageWindow): number => Math.floor(window.usedPercent);

/** "Resets in 3h 20m", "Resets in 45m", "Resets Dec 22, 1:00 PM"; '' without a reset time. */
export function resetText(resetsAt: number | null, now = Date.now()): string {
  if (resetsAt === null) return '';
  const minutes = Math.max(0, Math.ceil((resetsAt - now) / 60_000));
  if (minutes < 60) return `Resets in ${minutes}m`;
  if (minutes < 24 * 60) { const hours = Math.floor(minutes / 60), rest = minutes % 60; return `Resets in ${hours}h${rest ? ` ${rest}m` : ''}`; }
  return `Resets ${new Date(resetsAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`;
}

/** Short state words for pool accounts. */
export const accountStateText: Record<UsageAccountState, string> = { ready: 'Available', limited: 'Limit reached', unknown: 'No current data', unavailable: 'Not available' };
