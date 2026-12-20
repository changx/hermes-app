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

## Release record (2026-12-20)

Authorized by Jamie ("合并发布").

- Plugin 0.2.80: repository `main` `b0442a3`. Package `hermes-app-plugin-0.2.80-242f6ec4….tar.gz` (sha256 check passes), extracted to `plugin-releases/hermes-app/releases/0.2.80`; the files equal the source, and the only changes from 0.2.79 are `adapter.py`, `model_settings.py`, `plugin.yaml` and the new `provider_usage.py`. `current` 0.2.79 → 0.2.80 (shared by every profile). Gateway not restarted (PID 1683974, started 2026-12-19 19:28:28 PST); waits for Jamie. Until the restart the running plugin is 0.2.79: the clients do not see `provider_usage` and show nothing new.
- App: `main` `0c4c03e` (feature) and `8c56ae4` (version), tag `v0.1.170`, pushed atomically. Rollback branch `rollback/provider-usage-before-release` (`0f71ff3`).
- Expo Go: `apps/mobile` `npm ci` first (the push release `6ad3720` had added `expo-notifications` to the lockfile, but the running `node_modules` did not have it; without it `expo export` failed). Then only `hermes-app-expo.service` restarted (PID 4081036 → 2359412). Public iOS and Android manifests 200, SDK 58.0.0; launchAssets 200 (iOS 13342780 bytes, Android 13266532 bytes); both contain `Usage limits` and `/v1/provider-usage`.
- TestFlight: iOS update `4182a32c-0ca4-4cde-83f4-6d954d7ae9a9`, runtime `cb58c70b…` (build 4), commit `8c56ae4`. It is the first update for this runtime. Public manifest returns this id with `expo-signature`; bundle 200, 14119146 bytes, SHA-256 `30d43a58…06d6` equals the record, contains `Usage limits`. Build 3 (runtime `b32a4b59…`) gets no update.
- Desktop v0.1.170: Mac mini build, tests 388 (308 pass, 0 fail, 80 skipped), `npm audit` 0, `spctl` `source=Notarized Developer ID`. GitHub Release `Hermes-0.1.170-macOS-arm64.dmg` (147122339 bytes) and `.sha256`. Update feed: 0.1.169 gets 0.1.170 (zip 134312680 bytes, SHA-256 `e7c164e7…a87c`); 0.1.170 gets 204. Release v0.1.168 pruned (keep newest 2).
- Rollback: plugin `current` back to `releases/0.2.79` and a Gateway restart; App `git revert 0c4c03e`, restart Expo, TestFlight `rollback --platform ios --runtime cb58c70b01e88555c25e32b4a948a27c975fa102 --embedded`; desktop: release a higher version.
- Pending: Jamie restarts `hermes-gateway.service`; then check the authenticated capability `provider_usage` and `GET /v1/provider-usage` on hermes-app-dev and jamie. Mac (v0.1.170) and iPhone (Expo Go reload; TestFlight build 4, two cold launches) acceptance.
