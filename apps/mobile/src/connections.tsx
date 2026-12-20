import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { useRouter } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import NetInfo from '@react-native-community/netinfo';
import { LocalDraftMap } from '../../../packages/client/src/localDraftMap';
import { connectionFailure, isRetryableError } from '../../../packages/client/src/index';
import { LivePageClient } from '../../../packages/client/src/livePages';
import { sessionServer } from '../../../packages/client/src/sessionLinks';
import { bindLocalDraftStorage } from './localDraftStorage';
import { nativeTransport } from './transport';
import { completePairing, newPairing, normalizePairingCode, type PendingPairing } from './pairing';
import { normalizeBase, type Connection, type SendRecord } from './send';
import { MobileOutbox, OutboxStore, type NetworkState } from './outbox';
import { reconciledSendNotice } from './sendNotice';
import { releaseComposerDraft, type ComposerDraft } from './Attachments';
import { useAgentName } from './AgentSettings';
import { ConnectionListError, MAX_CONNECTIONS, loadSlots, removeSlot, reserveSlot, saveSlotName, serverName, slotKeys, slotServer, type SavedSlot } from './connectionSlots';
import { ConnectionScope as NavigationScope, SessionNavigationProvider } from './sessionNavigation';
import { loadGroups, saveGroups } from './connectionGroupStore';
import { NO_GROUPS, addGroup as addGroupTo, assignConnection, forgetConnection, pruneMembers, removeGroup as removeGroupFrom, renameGroup as renameGroupIn, setActiveGroup as setActiveGroupIn, showsConnection, type ConnectionGroups } from '../../../packages/client/src/connectionGroups';
import { forgetPushSlot, pushInstallId } from './pushRegistry';
import { ActivityWindow, IDLE_LIVENESS_MS, LIVENESS_MS, LIVE_BACKOFF_JITTER, LIVE_BACKOFF_MS, needsFastLiveness } from './liveness';

/**
 * One saved Hermes connection at run time. Each connection owns its SDK
 * client, outbox, retry state and errors; one failure never stops another.
 */
export type ConnectionRuntime = Readonly<{
  /** Shown name: `customName`, else the server's host name. */
  slot: string; name: string; customName: string | null; server: string | null;
  config: Connection | null; client: LivePageClient | null; outbox: MobileOutbox | null;
  status: NetworkState | 'pairing'; retryAt: number | null; failed: boolean;
  records: SendRecord[]; error: string; loading: boolean; connectionEpoch: number;
  pairing: PendingPairing | null; pairingStatus: string; damaged: boolean;
}>;

type Shared = {
  ready: boolean; listError: string; revision: number;
  connections: readonly ConnectionRuntime[];
  textDrafts: React.RefObject<LocalDraftMap<string>>;
  composerDrafts: React.RefObject<LocalDraftMap<ComposerDraft>>;
  forgottenConnections: React.RefObject<Set<string>>;
  draftError: string;
  addConnection(server: string, code: string): Promise<string>;
  removeConnection(slot: string): Promise<void>;
  /** Saves this device's name for a connection; an empty name restores the host name. */
  renameConnection(slot: string, name: string): Promise<void>;
  cancelPairing(slot: string): Promise<void>;
  /** Marks recent use; keeps the faster connection check for a short time. */
  noteActivity(): void;
  /** Connection groups of this device (docs/connection-groups.md). `groupsError`: saved groups could not be read; every connection shows. */
  groups: ConnectionGroups; groupsError: boolean;
  /** The connections that the active group shows: the tabs, new conversation and new channel list only these. */
  shownConnections: readonly ConnectionRuntime[];
  setActiveGroup(id: string | null): Promise<void>;
  addGroup(name: string): Promise<void>;
  renameGroup(id: string, name: string): Promise<void>;
  removeGroup(id: string): Promise<void>;
  assignGroup(slot: string, id: string | null): Promise<void>;
};
const SharedContext = createContext<Shared | null>(null);
export function useConnections(): Shared {
  const value = useContext(SharedContext);
  if (!value) throw new Error('AppProvider is required');
  return value;
}

/** Fields that the existing connection pages read through `useApp()`. */
export type AppContextValue = {
  ready: boolean; slot: string; name: string; config: Connection | null; client: LivePageClient | null;
  agentName: ReturnType<typeof useAgentName>; revision: number;
  records: SendRecord[]; connectionEpoch: number; loading: boolean; status: NetworkState; error: string;
  multiple: boolean;
  textDrafts: React.RefObject<LocalDraftMap<string>>; outboxRef: React.RefObject<MobileOutbox | null>;
  composerDrafts: React.RefObject<LocalDraftMap<ComposerDraft>>;
  forgottenConnections: React.RefObject<Set<string>>;
};
const AppContext = createContext<AppContextValue | null>(null);
export function useApp(): AppContextValue {
  const context = useContext(AppContext);
  if (!context) throw new Error('A connection scope is required');
  return context;
}
export function useOptionalApp(): AppContextValue | null { return useContext(AppContext); }
/** The connection scope without the account-wide `revision`. Its value changes only
 * when this connection's own fields change, so a Thread page that reads it does not
 * render again for every change on every page. Pair it with `usePageVersion`. */
export type AppScopeValue = Omit<AppContextValue, 'revision'>;
const AppScopeContext = createContext<AppScopeValue | null>(null);
export function useAppScope(): AppScopeValue {
  const context = useContext(AppScopeContext);
  if (!context) throw new Error('A connection scope is required');
  return context;
}

type Mutable = { -readonly [K in keyof ConnectionRuntime]: ConnectionRuntime[K] };
const emptyRuntime = (saved: SavedSlot): Mutable => {
  const server = slotServer(saved);
  return { slot: saved.slot, name: saved.name ?? serverName(server), customName: saved.name ?? null, server, config: saved.config, client: null, outbox: null,
    status: saved.pending ? 'pairing' : 'suspended', retryAt: null, failed: false, records: [], error: saved.damaged ? 'This saved connection could not be read. Remove it and pair again.' : '',
    loading: !!saved.config, connectionEpoch: 0, pairing: saved.pending, pairingStatus: '', damaged: !!saved.damaged };
};
const PAIR_ERROR = 'Could not pair. Check the pairing code or contact your admin.';
const randomSlot = () => Array.from(Crypto.getRandomBytes(12), n => n.toString(16).padStart(2, '0')).join('');

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false), [listError, setListError] = useState(''), [draftError, setDraftError] = useState('');
  const [revision, setRevision] = useState(0);
  const runtimes = useRef(new Map<string, Mutable>());
  const [, publish] = useState(0);
  const changed = useCallback(() => publish(n => n + 1), []);
  const textDrafts = useRef(new LocalDraftMap<string>(value => !!value.trim()));
  const composerDrafts = useRef(new LocalDraftMap<ComposerDraft>(value => value.items.length > 0));
  const forgottenConnections = useRef(new Set<string>());
  const [groups, setGroups] = useState<ConnectionGroups>(NO_GROUPS), [groupsError, setGroupsError] = useState(false);
  const groupsRef = useRef<ConnectionGroups>(NO_GROUPS);
  const appActive = useRef(AppState.currentState === 'active');
  const pairings = useRef(new Map<string, { controller: AbortController; promise: Promise<unknown> }>());
  const stops = useRef(new Map<string, () => void>());
  const mutation = useRef<Promise<unknown>>(Promise.resolve());
  const serialize = useCallback(<T,>(work: () => Promise<T>): Promise<T> => {
    const result = mutation.current.then(work); mutation.current = result.catch(() => {}); return result;
  }, []);
  const update = useCallback((slot: string, patch: Partial<Mutable>) => {
    const current = runtimes.current.get(slot);
    if (!current) return;
    runtimes.current.set(slot, { ...current, ...patch }); changed();
  }, [changed]);

  // One client and outbox per paired connection. Closing one never touches peers.
  const start = useCallback((slot: string, config: Connection) => {
    stops.current.get(slot)?.();
    let active = true;
    const transport = nativeTransport(config.baseUrl);
    let box: MobileOutbox | null = null;
    const live = () => active && runtimes.current.get(slot)?.config === config;
    const sdk = new LivePageClient({ ...transport, token: () => config.token,
      livenessMs: LIVENESS_MS, idleLivenessMs: IDLE_LIVENESS_MS, backoffMs: LIVE_BACKOFF_MS, backoffJitter: LIVE_BACKOFF_JITTER,
      onChange: () => { if (live()) { setRevision(n => n + 1); box?.reconcile(); } },
      onConnectionState: (state: NetworkState) => {
        if (!live()) return;
        box?.setConnection(state);
        const runtime = runtimes.current.get(slot)!;
        const patch: Partial<Mutable> = { status: state };
        if (state === 'connecting' || state === 'syncing' || state === 'online') patch.failed = false;
        if (state === 'online') { patch.loading = false; patch.connectionEpoch = runtime.connectionEpoch + 1; if (runtime.error.startsWith('Could not connect')) patch.error = ''; }
        if (state === 'blocked') { patch.loading = false; patch.error = 'Could not connect. Contact your admin. Unsent messages are still here.'; }
        update(slot, patch);
        if (state === 'online') box?.reconcile();
      },
      onRetryScheduled: (deadline: number | null) => { if (live()) update(slot, { retryAt: deadline }); },
      onError: (failure: Error) => { if (live()) { console.info('[connection]', connectionFailure(failure)); if (!isRetryableError(failure)) update(slot, { failed: true }); } },
    } as ConstructorParameters<typeof LivePageClient>[0]);
    box = new MobileOutbox(new OutboxStore(SecureStore, config), sdk, (items, notice) => {
      if (!live()) return;
      const runtime = runtimes.current.get(slot)!;
      update(slot, { records: items, error: reconciledSendNotice(runtime.error, items, notice) });
    }, undefined, undefined, undefined, true);
    update(slot, { client: sdk, outbox: box, config, status: 'connecting', retryAt: null, failed: false, loading: true, error: '', records: [] });
    (async () => {
      try {
        await box.start();
        if (live() && appActive.current) await sdk.connect();
      } catch { if (live()) update(slot, { loading: false, error: "Could not load your messages. Don't clear this app's data; reopen the app." }); }
    })();
    const stop = () => { active = false; sdk.close(); void box?.stop(); if (stops.current.get(slot) === stop) stops.current.delete(slot); };
    stops.current.set(slot, stop);
  }, [update]);

  // Pairing runs per slot; it never replaces another saved connection.
  const pair = useCallback((slot: string, pending: PendingPairing) => {
    if (AppState.currentState === 'background') return;
    const previous = pairings.current.get(slot);
    previous?.controller.abort();
    const controller = new AbortController();
    update(slot, { status: 'pairing', pairing: pending, error: '', pairingStatus: '' });
    const promise = (previous?.promise ?? Promise.resolve()).catch(() => {}).then(() => completePairing(pending, { store: SecureStore, signal: controller.signal, keys: slotKeys(slot),
      onStatus: value => { if (!controller.signal.aborted) update(slot, { pairingStatus: value }); } }))
      .then(saved => {
        if (controller.signal.aborted || !runtimes.current.has(slot)) return;
        update(slot, { pairing: null, pairingStatus: '', config: saved });
        start(slot, saved);
      }).catch(() => {
        if (!controller.signal.aborted && runtimes.current.has(slot)) update(slot, { pairingStatus: '', error: PAIR_ERROR, status: 'blocked' });
      }).finally(() => { if (pairings.current.get(slot)?.controller === controller) pairings.current.delete(slot); });
    pairings.current.set(slot, { controller, promise });
  }, [start, update]);

  useEffect(() => {
    let mounted = true;
    let stopDraftStorage: (() => void) | undefined;
    loadSlots(SecureStore).then(slots => {
      if (!mounted) return;
      try {
        stopDraftStorage = bindLocalDraftStorage(textDrafts.current, composerDrafts.current, () => {
          if (mounted) setDraftError('Your draft could not be saved on this device. Keep the app open and copy your text before closing it.');
        }, { onLeave: listener => { const subscription = AppState.addEventListener('change', state => { if (state !== 'active') listener(); }); return () => subscription.remove(); } });
      } catch { setDraftError("Could not load your local drafts. Don't clear this app's data; reopen the app."); }
      for (const saved of slots) runtimes.current.set(saved.slot, emptyRuntime(saved));
      changed();
      // A damaged group item shows every connection and blocks group changes, so it is never overwritten.
      loadGroups(SecureStore).then(state => {
        if (!mounted) return;
        groupsRef.current = pruneMembers(state, slots.map(saved => saved.slot)); setGroups(groupsRef.current);
      }).catch(() => { if (mounted) setGroupsError(true); });
      for (const saved of slots) {
        if (saved.config) start(saved.slot, saved.config);
        else if (saved.pending) pair(saved.slot, saved.pending);
      }
    }).catch(error => {
      if (mounted) setListError(error instanceof ConnectionListError ? 'The saved connection list could not be loaded. Reopen Hermes to try again. Existing connections are unchanged.'
        : "Could not load your connections. Don't clear this app's data; reopen the app.");
    }).finally(() => { if (mounted) setReady(true); });
    return () => {
      mounted = false; stopDraftStorage?.();
      for (const stop of [...stops.current.values()]) stop();
      for (const task of pairings.current.values()) task.controller.abort();
    };
  }, []);

  // Battery: a quiet connection checks itself less often. See docs/mobile-battery.md.
  const applyLiveness = useCallback(() => {
    const recent = activity.current?.active ?? false;
    for (const runtime of runtimes.current.values()) {
      const client = runtime.client;
      if (!client) continue;
      client.setLivenessIdle(!needsFastLiveness({ records: runtime.records, threads: client.threads.values(), receipts: client.receipts.values() }, recent));
    }
  }, []);
  const activity = useRef<ActivityWindow | null>(null);
  if (activity.current === null) activity.current = new ActivityWindow(() => applyLiveness());
  const noteActivity = useCallback(() => activity.current?.note(), []);
  useEffect(() => { applyLiveness(); });
  useEffect(() => {
    if (AppState.currentState === 'active') activity.current?.note();
    return () => activity.current?.stop();
  }, []);

  // A device network change retries a waiting connection at once, or checks an
  // open one. The first report is only the starting state.
  useEffect(() => {
    let last: string | null = null;
    const unsubscribe = NetInfo.addEventListener(state => {
      const key = `${state.type}|${state.isConnected}`;
      const changed = last !== null && key !== last;
      last = key;
      if (!changed || state.isConnected === false || !appActive.current) return;
      for (const runtime of runtimes.current.values()) runtime.client?.networkChanged();
    });
    return () => unsubscribe();
  }, []);

  // Foreground connects every paired connection; background pauses all.
  useEffect(() => {
    let foreground = AppState.currentState === 'active';
    const sub = AppState.addEventListener('change', state => {
      const next = state === 'active';
      appActive.current = next;
      if (next && !foreground) activity.current?.note();
      for (const runtime of runtimes.current.values()) {
        if (!next) {
          pairings.current.get(runtime.slot)?.controller.abort();
          if (runtime.client) { runtime.outbox?.setConnection('suspended'); runtime.client.suspendConnection(); update(runtime.slot, { status: 'suspended', failed: false }); }
        } else if (!foreground) {
          if (runtime.client) { update(runtime.slot, { status: 'connecting' }); runtime.client.connect().catch(() => { /* SDK retry loop owns recovery */ }); }
          else if (runtime.pairing) pair(runtime.slot, runtime.pairing);
        }
      }
      foreground = next;
    });
    return () => sub.remove();
  }, [pair, update]);

  const addConnection = useCallback((server: string, code: string) => serialize(async () => {
    if (!ready || listError) throw new ConnectionListError('The saved connection list is unavailable. Reopen Hermes.');
    const base = normalizeBase(server), normalizedCode = normalizePairingCode(code);
    const current = [...runtimes.current.values()];
    if (current.some(runtime => runtime.server && sessionServer(runtime.server) === sessionServer(base))) throw new ConnectionListError('This server is already saved. Use its existing connection.');
    if (current.length >= MAX_CONNECTIONS) throw new ConnectionListError('This version supports eight connections. Remove one before adding another.');
    const slot = await reserveSlot(SecureStore, current.map(runtime => ({ slot: runtime.slot, config: runtime.config, pending: runtime.pairing })), randomSlot);
    const pending = newPairing(base, normalizedCode, Platform.OS === 'ios' ? 'iPhone' : 'Android', Crypto.randomUUID(), await Crypto.getRandomBytesAsync(44));
    runtimes.current.set(slot, emptyRuntime({ slot, config: null, pending }));
    changed();
    pair(slot, pending);
    return slot;
  }), [ready, listError, serialize, pair, changed]);

  // Removes only this connection: its credential, client, outbox, drafts and pages.
  const removeConnection = useCallback((slot: string) => serialize(async () => {
    const runtime = runtimes.current.get(slot);
    if (!runtime) return;
    const task = pairings.current.get(slot);
    task?.controller.abort();
    await task?.promise.catch(() => {});
    const identity = runtime.config?.id ?? runtime.pairing?.config.id;
    if (identity) forgottenConnections.current.add(identity);
    const box = runtime.outbox;
    // Notifications for this connection stop with it (docs/push-notifications.md); offline removal still proceeds.
    if (runtime.client?.pushTarget) await pushInstallId().then(id => runtime.client!.unregisterPush(id)).catch(() => {});
    await forgetPushSlot(slot);
    stops.current.get(slot)?.();
    try {
      if (box) { await box.stop(); await box.storage.clear(); }
      await removeSlot(SecureStore, slot);
    } catch (error) {
      // Keep the identity listed so the user can retry; the client stays stopped.
      update(slot, { client: null, outbox: null, status: 'suspended', error: 'Could not finish removing this connection. Try again.' });
      throw error;
    }
    if (identity) {
      const prefix = identity + ':';
      for (const key of [...textDrafts.current.keys()]) if (key.startsWith(prefix)) textDrafts.current.delete(key);
      for (const [key, draft] of [...composerDrafts.current]) if (key.startsWith(prefix)) { composerDrafts.current.delete(key); releaseComposerDraft(draft); }
    }
    runtimes.current.delete(slot);
    // A later pairing in this slot starts without a group. A failed save is pruned at the next start.
    const kept = forgetConnection(groupsRef.current, slot);
    if (kept !== groupsRef.current) {
      groupsRef.current = kept; setGroups(kept);
      if (!groupsError) await saveGroups(SecureStore, kept).catch(() => {});
    }
    changed();
  }), [serialize, changed, update, groupsError]);

  const cancelPairing = useCallback((slot: string) => removeConnection(slot), [removeConnection]);

  // Local display only: no credential, server or page changes.
  const renameConnection = useCallback((slot: string, value: string) => serialize(async () => {
    const runtime = runtimes.current.get(slot);
    if (!runtime) throw new ConnectionListError('Connection unavailable');
    const customName = await saveSlotName(SecureStore, slot, value);
    if (!runtimes.current.has(slot)) return;
    update(slot, { customName, name: customName ?? serverName(runtime.server) });
  }), [serialize, update]);

  // Group changes: saved and read back before the lists change. Local display only.
  const changeGroups = useCallback((change: (state: ConnectionGroups) => ConnectionGroups) => serialize(async () => {
    if (groupsError) throw new Error('Saved groups could not be read. Reopen Hermes to try again.');
    const next = change(groupsRef.current);
    if (next === groupsRef.current) return;
    await saveGroups(SecureStore, next);
    groupsRef.current = next; setGroups(next);
  }), [serialize, groupsError]);
  const setActiveGroup = useCallback((id: string | null) => changeGroups(state => setActiveGroupIn(state, id)), [changeGroups]);
  const addGroup = useCallback((name: string) => changeGroups(state =>
    addGroupTo(state, name, 'g' + Array.from(Crypto.getRandomBytes(8), n => n.toString(16).padStart(2, '0')).join(''))), [changeGroups]);
  const renameGroup = useCallback((id: string, name: string) => changeGroups(state => renameGroupIn(state, id, name)), [changeGroups]);
  const removeGroup = useCallback((id: string) => changeGroups(state => removeGroupFrom(state, id)), [changeGroups]);
  const assignGroup = useCallback((slot: string, id: string | null) => changeGroups(state => {
    if (!runtimes.current.has(slot)) throw new ConnectionListError('Connection unavailable');
    return assignConnection(state, slot, id);
  }), [changeGroups]);

  const connections = [...runtimes.current.values()] as readonly ConnectionRuntime[];
  const shownConnections = groups.active === null ? connections : connections.filter(runtime => showsConnection(groups, runtime.slot));
  const shared: Shared = { ready, listError, revision, connections, textDrafts, composerDrafts, forgottenConnections, draftError,
    addConnection, removeConnection, renameConnection, cancelPairing, noteActivity,
    groups, groupsError, shownConnections, setActiveGroup, addGroup, renameGroup, removeGroup, assignGroup };
  const navigation = useMemo(() => ({ connection: null, owner: null,
    hasPage: (slot: string, id: string) => !!runtimes.current.get(slot)?.client?.page(id),
    connectionForServer: (server: string) => {
      const target = sessionServer(server);
      return [...runtimes.current.values()].find(runtime => runtime.config && sessionServer(runtime.config.baseUrl) === target)?.slot ?? null;
    } }), []);
  return <SharedContext.Provider value={shared}><SessionNavigationProvider value={navigation}>{children}</SessionNavigationProvider></SharedContext.Provider>;
}

/** Narrows `useApp()` and navigation to one saved connection. */
export function ConnectionScope({ slot, children, fallback = null }: { slot: string; children: React.ReactNode; fallback?: React.ReactNode }) {
  const shared = useConnections();
  const runtime = shared.connections.find(item => item.slot === slot);
  const config = runtime?.config ?? null;
  const agentName = useAgentName(config?.id ?? null);
  const outboxRef = useRef<MobileOutbox | null>(null);
  outboxRef.current = runtime?.outbox ?? null;
  const scope = useMemo<AppScopeValue | null>(() => runtime ? {
    ready: shared.ready, slot, name: runtime.name, config, client: runtime.client, agentName,
    records: runtime.records, connectionEpoch: runtime.connectionEpoch, loading: runtime.loading,
    status: runtime.status === 'pairing' ? 'connecting' : runtime.status, error: runtime.error || shared.draftError,
    multiple: shared.connections.length > 1,
    textDrafts: shared.textDrafts, composerDrafts: shared.composerDrafts, forgottenConnections: shared.forgottenConnections, outboxRef,
  } : null, [runtime, shared.ready, shared.draftError, shared.connections.length, slot, config, agentName, shared.textDrafts, shared.composerDrafts, shared.forgottenConnections]);
  const value = useMemo<AppContextValue | null>(() => scope ? { ...scope, revision: shared.revision } : null, [scope, shared.revision]);
  if (!value) return <>{fallback}</>;
  return <AppScopeContext.Provider value={scope}><AppContext.Provider value={value}>
    <NavigationScope connection={slot} owner={config?.id ?? slot}>{children}</NavigationScope>
  </AppContext.Provider></AppScopeContext.Provider>;
}

/** Route parameter for a connection. Older routes without it use the primary slot. */
export function routeConnection(value: string | string[] | undefined): string | null {
  if (value === undefined) return 'primary';
  return typeof value === 'string' && /^(primary|[0-9a-f]{24})$/.test(value) ? value : null;
}
