import React, { useEffect, useMemo, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { Stack, useNavigationContainerRef, usePathname } from 'expo-router';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { FontSizeProvider, useFontSize } from '../FontSize';
import { AppProvider, useConnections } from '../App';
import { ViewerProvider, useViewerOwner } from '../Viewers';
import { NetworkStatusToast } from '../NetworkStatusToast';
import { CopyToast } from '../CopyToast';
import { removedConnectionRoutes } from '../routeOwnership';
import { installClientLogs, setClientLogRoute, setClientLogSinks } from '../clientLogs';
import { PushNotifications } from '../pushNotifications';

installClientLogs();

export const unstable_settings = { anchor: '(tabs)' };

/**
 * The Stack is never remounted for a connection change. Removing one
 * connection pops only its own routes and viewers; pages of other
 * connections keep their scene, scroll position and draft.
 */
function RouteOwnership({ owners }: { owners: ReadonlyMap<string, string | null> }) {
  const navigation = useNavigationContainerRef();
  const ownerOf = useViewerOwner();
  const known = useRef(owners);
  useEffect(() => {
    const removed = new Set([...known.current.keys()].filter(slot => !owners.has(slot)));
    const removedOwners = new Set([...known.current].filter(([slot]) => removed.has(slot)).flatMap(([, owner]) => owner ? [owner] : []));
    known.current = owners;
    if (!removed.size || !navigation.isReady()) return;
    const next = removedConnectionRoutes(navigation.getRootState(), removed, id => { const owner = ownerOf(id); return !!owner && removedOwners.has(owner); });
    if (next) navigation.reset(next);
  }, [owners, navigation, ownerOf]);
  return null;
}

function NativeRoutes() {
  const { ready, connections } = useConnections();
  const { scale } = useFontSize();
  const owners = useMemo(() => new Map(connections.map(c => [c.slot, c.config?.id ?? c.pairing?.config.id ?? null])), [connections]);
  return <ViewerProvider>
    <RouteOwnership owners={owners} />
    <Stack screenOptions={{ keyboardHandlingEnabled: true, headerTransparent: false, headerBackButtonDisplayMode: 'minimal', contentStyle: { backgroundColor: '#f8fafc' }, headerTintColor: '#2b4e81',
      headerTitleStyle: { fontSize: 17 * scale }, headerBackTitleStyle: { fontSize: 17 * scale } }}>
      <Stack.Screen name="(tabs)" options={{ headerShown: false, title: 'Home' }} />
      <Stack.Screen name="welcome" options={{ headerShown: false }} />
      <Stack.Protected guard={!ready || connections.length > 0}>
        <Stack.Screen name="new-channel" options={{ title: 'New channel' }} />
        <Stack.Screen name="new-thread" options={{ title: 'New conversation' }} />
        <Stack.Screen name="automations/[automationId]" getId={({ params }) => `${params?.connection ?? 'primary'}:${params?.automationId}`} options={{ title: 'Automation' }} />
        <Stack.Screen name="channels/[channelId]" getId={({ params }) => `${params?.connection ?? 'primary'}:${params?.channelId}`} options={{ title: 'Channel' }} />
        <Stack.Screen name="channels/[channelId]/context" options={{ title: 'Channel context' }} />
        <Stack.Screen name="channels/[channelId]/agents" options={{ title: 'AGENTS.md' }} />
        <Stack.Screen name="channels/[channelId]/new-topic" options={{ title: 'New topic' }} />
        <Stack.Screen name="channels/[channelId]/automations" options={{ title: 'Automations' }} />
        <Stack.Screen name="threads/[threadId]" getId={({ params }) => `${params?.connection ?? (params?.server ? 'link:' + params.server : 'primary')}:${params?.threadId}`} options={{ title: 'Conversation' }} />
        <Stack.Screen name="threads/[threadId]/options" options={{ title: 'Session options' }} />
        <Stack.Screen name="threads/[threadId]/labels" options={{ title: 'Labels' }} />
        <Stack.Screen name="threads/[threadId]/files" options={{ title: 'Session files' }} />
        <Stack.Screen name="settings/index" options={{ title: 'Settings' }} />
        <Stack.Screen name="settings/connection" options={{ title: 'Connection' }} />
        <Stack.Screen name="settings/vault" options={{ title: 'Passwords & Logins' }} />
        <Stack.Screen name="settings/env-keys" options={{ title: 'API keys' }} />
        <Stack.Screen name="settings/profile-files" options={{ title: 'Persona & memory' }} />
        <Stack.Screen name="settings/profile-file" options={{ title: '' }} />
        <Stack.Screen name="settings/add-connection" options={{ title: 'Add connection' }} />
        <Stack.Screen name="settings/groups" options={{ title: 'Groups' }} />
        <Stack.Screen name="settings/group" options={{ title: 'Group' }} />
        <Stack.Screen name="settings/font-size" options={{ title: 'Font size' }} />
        <Stack.Screen name="settings/app-icon" options={{ title: 'App icon' }} />
        <Stack.Screen name="viewer/[id]" options={{ title: 'View' }} />
      </Stack.Protected>
    </Stack>
  </ViewerProvider>;
}

/** Crash reports go to the connected servers and name the open route. */
function ClientLogSinks() {
  const { connections } = useConnections();
  const pathname = usePathname();
  useEffect(() => { setClientLogRoute(pathname); }, [pathname]);
  const clients = useMemo(() => connections.flatMap(c => c.client && c.config ? [c.client] : []), [connections]);
  useEffect(() => { setClientLogSinks(clients); }, [clients]);
  return null;
}

/** One status line: the first connection that needs attention, named when several exist. */
function ConnectionToast() {
  const { connections } = useConnections();
  const live = connections.filter(c => c.client);
  const target = live.find(c => c.status !== 'online' && (c.status !== 'suspended' || c.failed)) ?? live[0];
  if (!target) return null;
  return <NetworkStatusToast state={target.status === 'pairing' ? 'connecting' : target.status} retryAt={target.retryAt} failed={target.failed}
    source={connections.length > 1 ? target.name : undefined} />;
}

/** Observes touches only to note recent use; it never claims the responder. */
function ActivityCapture({ children }: { children: React.ReactNode }) {
  const { noteActivity } = useConnections();
  return <View style={styles.fill} onStartShouldSetResponderCapture={() => { noteActivity(); return false; }}>{children}</View>;
}

export default function RootLayout() {
  return <SafeAreaProvider><FontSizeProvider><KeyboardProvider><AppProvider><ActivityCapture><NativeRoutes /><ClientLogSinks /><PushNotifications /><ConnectionToast /><CopyToast /></ActivityCapture></AppProvider></KeyboardProvider></FontSizeProvider></SafeAreaProvider>;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
