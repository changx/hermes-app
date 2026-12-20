# Provider usage limits

Requested by Jamie: next to the cache hit rate and the context size, show the usage of every provider. "Usage" here means the provider account's limits: subscription windows (Claude "Current session" and "Current week", Codex "Weekly") and API-key quotas. The Session token counts stay as they are (docs/session-token-usage.md).

## Source

Plugin 0.2.80, capability `provider_usage`, `GET /v1/provider-usage`. The plugin reads the account-usage cache that Hermes core keeps for its model picker (`agent.account_usage`, `agent.account_usage_cache`, `hermes_cli.inventory`). It does not call provider APIs itself and does not change core. See the plugin's `docs/provider-usage.md`.

- Providers with data today: `anthropic` with an OAuth (Claude subscription) login, `openai-codex`, and `openrouter` when its API key has a quota. Other providers show "no data".
- Core refreshes a reading in the background at most every 120 s. A reading older than 15 min is not shown.
- `pending`: the provider can report usage but the server has no current reading, for example the first read after a Gateway start. The clients read once more after 5 s.

Shared client (`packages/client/src/providerUsage.ts`): `supportsProviderUsage`, `providerUsage()` → `{ provider, providers: [{ id, name, windows, accounts, pending }] }`; `providerUsageSummary` (the default provider's most used window; in a pool, the account with the most room), `usedPercent` (rounded down), `resetText` ("Resets in 3h 20m", "Resets Dec 22, 1:00 PM").

## Desktop

- Session status bar: after the token usage, a button with the default provider's most used window, for example `Anthropic 44%`. Without a window for the default provider it shows `Limits`. Without any window it does not show.
- Tooltip and accessible name: `Anthropic, Current week: 44% used. Show usage limits of every provider.`
- The button opens the dialog "Usage limits": every provider, the default first and marked `Default`. Each window has a bar, `N% used` and the reset time. A window that caps only some models says so. Pool accounts show their state (`Available`, `Limit reached`, `No current data`, `Not available`). A provider without data says `This provider does not report usage limits.` Escape or Close closes it.
- Readings: `src/renderer/provider-usage.tsx`. One reading per connection and version (the Session's last message time; not while it runs), kept at most 60 s.
- IPC `desktop:provider-usage(threadId)`: the same access rule as `desktop:thread-usage`; the main process reads the connection of that Session.

## Mobile

Session options page, section `Usage limits` after `Usage`: one read-only row per window, the default provider first. Title `Provider · Window`, detail the reset time (and `Some models` for a model window), value `44%`. Pool accounts without windows show their state. A provider without data shows `No data`. The section is hidden without the capability, after a failed read, or when no provider has a window.

## Verification

- Plugin: `tests/p1/test_provider_usage.py`.
- Real data (read-only, hermes-app-dev profile, 2026-12-20): the first call gives `pending` for `anthropic` and `openai-codex`; ten seconds later it gives Anthropic `Current session` 30% and `Current week` 44%, Codex `Weekly` 3%, and `custom:venice` without data.
- Client: `packages/client/tests/provider-usage.test.mjs`.
- Desktop: `tests/session-status-bar.test.mjs` (button position and text at 1100 and 640 px, tooltip, dialog content, Escape, pending second read, nothing without data).
- Mobile: `tests/session-options.test.mjs` (rows, order, labels, not buttons, hidden section).
- Pending: real-device acceptance on Mac and iPhone.
