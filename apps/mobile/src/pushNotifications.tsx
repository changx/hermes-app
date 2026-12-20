import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { useNavigationContainerRef, useRouter } from 'expo-router';
import type * as NotificationsModule from 'expo-notifications';
import { parsePushEvent, showsInForeground, type PushEvent, type VisibleSession } from '../../../packages/client/src/push';
import { routeConnection, useConnections } from './connections';
import { navigateSession, threadRoute, useSessionScope } from './sessionNavigation';
import { loadPushInstances, pushInstallId, pushSlotFor, rememberPushInstance } from './pushRegistry';

/**
 * iOS remote notifications sent by the Hermes App plugin directly to APNs
 * (docs/push-notifications.md). The phone registers its APNs token with every
 * connection that offers `push`, decides what to show while the app is open, and
 * opens the right Session when a notification is tapped.
 *
 * Expo Go cannot receive our notifications (its token belongs to Expo Go), so the
 * module is loaded only in our own iOS build.
 */
const TOPIC = Constants.expoConfig?.ios?.bundleIdentifier ?? null;
export const pushAvailable = Platform.OS === 'ios' && !!TOPIC
  && Constants.executionEnvironment !== ExecutionEnvironment.StoreClient;
/** Release builds (TestFlight, App Store) use the production APNs environment. */
const ENVIRONMENT: 'production' | 'sandbox' = __DEV__ ? 'sandbox' : 'production';
const RETRY_MS = 60_000;

let loadedModule: typeof NotificationsModule | null | undefined;
function notifications(): typeof NotificationsModule | null {
  if (loadedModule === undefined) {
    try { loadedModule = pushAvailable ? require('expo-notifications') as typeof NotificationsModule : null; }
    catch { loadedModule = null; }
  }
  return loadedModule;
}

/** The Session page on screen; null on every other page. */
let visible: VisibleSession = null;

function eventOf(notification: NotificationsModule.Notification | undefined | null): PushEvent | null {
  const request = notification?.request;
  const trigger = request?.trigger as { type?: string; payload?: Record<string, unknown> } | null | undefined;
  const payload = trigger?.type === 'push' ? trigger.payload : undefined;
  return parsePushEvent(payload?.hermes ?? (request?.content?.data as Record<string, unknown> | undefined)?.hermes);
}

// Set before the first render: a notification can arrive while the app starts.
notifications()?.setNotificationHandler({
  handleNotification: async notification => {
    const event = eventOf(notification);
    const show = !event || showsInForeground(AppState.currentState === 'active', visible,
      { connection: pushSlotFor(event.instance), thread: event.thread });
    return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: false };
  },
});

export function PushNotifications() {
  const { ready, connections } = useConnections();
  const router = useRouter();
  const scope = useSessionScope();
  const navigation = useNavigationContainerRef();
  const [token, setToken] = useState<string | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const registered = useRef(new Map<string, string>());
  const retryAfter = useRef(new Map<string, number>());
  const asked = useRef(false);
  const pending = useRef<PushEvent | null>(null);

  useEffect(() => { if (pushAvailable) loadPushInstances().finally(() => setMapReady(true)); }, []);

  // Which Session page is on screen, for the foreground rule.
  useEffect(() => {
    if (!pushAvailable) return;
    const update = () => {
      const route = navigation.getCurrentRoute() as { name?: string; params?: object } | undefined;
      const params = (route?.params ?? {}) as { threadId?: unknown; connection?: string };
      const connection = route?.name === 'threads/[threadId]' ? routeConnection(params.connection) : null;
      visible = connection && typeof params.threadId === 'string' ? { connection, thread: params.threadId } : null;
    };
    update();
    const unsubscribe = navigation.addListener('state', update);
    return () => { unsubscribe(); visible = null; };
  }, [navigation]);

  const capable = connections.filter(c => c.status === 'online' && c.client?.pushTarget?.topic === TOPIC);
  const wanted = capable.length > 0;

  // Ask once, only when a connection can send; read the device token when allowed.
  useEffect(() => {
    const N = notifications();
    if (!N || !wanted || asked.current) return;
    asked.current = true;
    (async () => {
      let { status } = await N.getPermissionsAsync();
      if (status === 'undetermined') ({ status } = await N.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true, allowBadge: false } }));
      if (status !== 'granted') return;
      const device = await N.getDevicePushTokenAsync();
      if (typeof device.data === 'string') setToken(device.data);
    })().catch(() => { asked.current = false; });
  }, [wanted]);
  useEffect(() => {
    const N = notifications();
    if (!N) return;
    const subscription = N.addPushTokenListener(device => { if (typeof device.data === 'string') setToken(device.data); });
    return () => subscription.remove();
  }, []);

  // Register this install with each connection once per token and server instance.
  useEffect(() => {
    if (!token) return;
    const now = Date.now();
    for (const runtime of capable) {
      const client = runtime.client!, target = client.pushTarget!;
      const key = `${token}|${target.instance}`;
      if (registered.current.get(runtime.slot) === key || (retryAfter.current.get(runtime.slot) ?? 0) > now) continue;
      registered.current.set(runtime.slot, key);
      void (async () => {
        try {
          const instance = await client.registerPush(await pushInstallId(), { token, environment: ENVIRONMENT, topic: target.topic });
          await rememberPushInstance(instance, runtime.slot);
        } catch {
          if (registered.current.get(runtime.slot) === key) registered.current.delete(runtime.slot);
          retryAfter.current.set(runtime.slot, Date.now() + RETRY_MS);
        }
      })();
    }
  });

  // A tapped notification opens its Session on its own connection.
  const open = useCallback(() => {
    const event = pending.current;
    if (!event || !ready || !mapReady || !navigation.isReady()) return;
    const slot = connections.find(c => c.client?.pushTarget?.instance === event.instance)?.slot ?? pushSlotFor(event.instance);
    if (!slot || !connections.some(c => c.slot === slot)) return;
    pending.current = null;
    navigateSession(router, id => scope.hasPage(slot, id), event.thread, threadRoute(slot, event.thread));
  }, [ready, mapReady, connections, navigation, router, scope]);
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => { open(); });
  useEffect(() => {
    const N = notifications();
    if (!N) return;
    const take = (response: NotificationsModule.NotificationResponse | null) => {
      const event = eventOf(response?.notification);
      if (!event) return;
      pending.current = event;
      openRef.current();
      N.clearLastNotificationResponseAsync().catch(() => {});
    };
    N.getLastNotificationResponseAsync().then(take).catch(() => {});
    const subscription = N.addNotificationResponseReceivedListener(take);
    return () => subscription.remove();
  }, []);

  return null;
}
