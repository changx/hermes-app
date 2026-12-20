# Push notifications (iOS, direct APNs)

Status: released 2026-12-19 (plugin v0.2.79, App `17627c2`, TestFlight build 4); APNs keys set for `jamie` and `hermes-app-dev`. Active after the Gateway restart. Device acceptance pending.
Rules: [push design](push-notification-design.md). Mac app: [desktop notifications](desktop-notifications.md). Server details: plugin repository `docs/push.md`.

## What the user gets

- The TestFlight app shows a system notification when a task completes, when the Agent waits
  for an approval, an answer or a vault prompt (save login, verification code), when a message
  fails, and when an automation delivers a result.
- The notification title is the Session title. The text is one generic sentence, for example
  "Your task is complete." No message text, file or command is in the notification.
- While the app is open, the Session that is on screen gives no banner and no sound. Every
  other Session, and every other page, shows the banner, approvals included.
- A tap opens that Session on its own connection. Other open Session pages stay as they are.
- The first time a connection that can send notifications is online, iOS asks once for
  permission. The user changes the choice later in iOS Settings › Notifications › Hermes App.
- Expo Go gets no notifications: its device token belongs to Expo Go, not to Hermes App.

## Decisions (Jamie, 2026-12-19)

- The plugin sends directly to APNs. Hermes App does not use the Expo push service.
- Jamie handed the Apple account work to the Agent ("都交给你了").
- Every registered device of a profile receives every notification of that profile. Threads are
  shared by all members of a profile.
- The Session title is shown as the notification title (the design left names open). iOS
  "Show Previews" hides it on the lock screen when the user wants that.

## Apple account objects (created 2026-12-19)

| Object | Value |
|---|---|
| APNs key | "Hermes App APNs", Key ID `5NHCSFK85P`, team `4R5932XFRV`, **team-scoped, Production only** |
| Key file | `/home/hermes/.hermes/profiles/jamie/workspace/hermes-app/apns/AuthKey_5NHCSFK85P.p8` (600); backup on the Mac mini in `~/.hermes-signing/apns/` (700/600). Apple cannot download it again. |
| Bundle ID | `space.tuly.hermesapp` (portal id `9YFCD4W9LW`): capability `PUSH_NOTIFICATIONS` added (App Store Connect API shows `IN_APP_PURCHASE`, `PUSH_NOTIFICATIONS`) |

The key was created in the logged-in Chrome on the Mac mini (CDP route in the
`macmini-electron-probe` skill). The App Store Connect API cannot create APNs keys.
Enabling the capability invalidated the old App Store profile; the next `-exportArchive` with
the team API key makes a new one with `aps-environment`.

## Client parts

| Part | File |
|---|---|
| Capability `push` → `pushTarget`, `registerPush`, `unregisterPush` | `packages/client/src/index.ts` |
| Payload parser and foreground rule (pure) | `packages/client/src/push.ts`, tests `packages/client/tests/push.test.mjs` |
| Permission, device token, registration, foreground handler, tap navigation | `apps/mobile/src/pushNotifications.tsx` (mounted in `app/_layout.tsx`) |
| Install ID and instance → connection map (SecureStore) | `apps/mobile/src/pushRegistry.ts` |
| Unregister when a connection is removed | `apps/mobile/src/connections.tsx` `removeConnection` |
| Native module and entitlement | `expo-notifications` ~58.1.7, `app.json` plugin `["expo-notifications", {"mode": "production"}]` |

- Registration: `PUT /v1/push/devices/{install_id}` with the native APNs token
  (`getDevicePushTokenAsync`), environment `production` (`sandbox` only in a `__DEV__` build) and
  the bundle ID. Once per token and server instance in each app run; a failure retries after 60 s.
- The server's `instance` (from the capability and the registration answer) is saved per
  connection slot, so a tap at cold start opens the right connection before it is online.
- The module is loaded only on iOS outside Expo Go. Without the native module (an older build
  that receives this JavaScript) the `require` fails inside `try` and push stays off.

## Native change and runtime

`expo-notifications` and the entitlement change the fingerprint runtime: `b32a4b59…` (builds 1–3)
→ `cb58c70b01e88555c25e32b4a948a27c975fa102`. An update for the new runtime reaches only a new
TestFlight build (build 4). Build 3 keeps its last update until the new build is installed.

## Verification so far

- Plugin: `tests/p1/test_push.py` (8 tests) pass. Real APNs check with the new key: production
  host returned `400 BadDeviceToken` for a dummy token (provider token accepted); sandbox host
  returned `403 BadEnvironmentKeyInToken` (production-only key).
- Client: `scripts/client-check.sh` 208/208; mobile `tsc` clean; mobile `npm test` 323/323;
  `expo export --platform ios` contains the new code.
- TestFlight build 4 (commit `6ad3720` + build-script fix): runtime `cb58c70b…`, Apple Distribution signature, profile "iOS Team Store Provisioning Profile: space.tuly.hermesapp", `aps-environment=production` in the signed app, `altool` validate and upload OK (delivery `396fd7e6-6998-49a6-8315-6c970c2e189d`), App Store Connect `VALID` + `IN_BETA_TESTING`.
- Plugin P1 suite (main `70d0e10` vs branch): one extra failure, `test_native_commands_runner.py::test_real_native_command_replies_are_history_only`. Run alone 3 times on each tree it failed once on each (different assertions), so it is an intermittent test, not a push regression.
- Not yet verified: build 4 on the iPhone, the permission prompt, delivery in background, lock
  screen and foreground, and the tap target. These need the TestFlight build and Jamie's iPhone.
