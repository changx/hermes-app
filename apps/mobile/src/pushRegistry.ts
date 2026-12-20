import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';

/**
 * Device-side push state that outlives one app run (docs/push-notifications.md):
 * - the random install ID this phone registers with every server;
 * - which connection slot each server's push `instance` belongs to, so a tap on a
 *   notification opens the right connection even before that connection is online.
 * No token or credential is stored here.
 */
const INSTALL_KEY = 'hermes-app-push-install-v1';
const INSTANCES_KEY = 'hermes-app-push-instances-v1';
const INSTALL = /^[A-Za-z0-9_-]{8,64}$/;
const SLOT = /^(primary|[0-9a-f]{24})$/;

let install: Promise<string> | null = null;
/** The random ID of this app install. */
export function pushInstallId(): Promise<string> {
  install ??= (async () => {
    const saved = await SecureStore.getItemAsync(INSTALL_KEY);
    if (saved && INSTALL.test(saved)) return saved;
    const id = 'ios_' + Array.from(Crypto.getRandomBytes(16), n => n.toString(16).padStart(2, '0')).join('');
    await SecureStore.setItemAsync(INSTALL_KEY, id);
    return id;
  })();
  install.catch(() => { install = null; });
  return install;
}

let instances = new Map<string, string>();
let loaded: Promise<void> | null = null;
let writes: Promise<unknown> = Promise.resolve();

/** Reads the saved instance → slot map once. */
export function loadPushInstances(): Promise<void> {
  loaded ??= SecureStore.getItemAsync(INSTANCES_KEY).then(raw => {
    const saved = raw ? JSON.parse(raw) as unknown : null;
    if (!saved || typeof saved !== 'object') return;
    for (const [instance, slot] of Object.entries(saved as Record<string, unknown>))
      if (typeof slot === 'string' && SLOT.test(slot) && !instances.has(instance)) instances.set(instance, slot);
  }).catch(() => {});
  return loaded;
}

export function pushSlotFor(instance: string): string | null {
  return instances.get(instance) ?? null;
}

function save() {
  const value = JSON.stringify(Object.fromEntries(instances));
  writes = writes.then(() => SecureStore.setItemAsync(INSTANCES_KEY, value)).catch(() => {});
  return writes;
}

/** A server confirmed a registration: its instance belongs to this slot. */
export function rememberPushInstance(instance: string, slot: string) {
  if (instances.get(instance) === slot) return Promise.resolve();
  const next = new Map([...instances].filter(([, owner]) => owner !== slot));
  next.set(instance, slot);
  instances = next;
  return save();
}

/** The connection was removed: its notifications no longer open anything. */
export function forgetPushSlot(slot: string) {
  const next = new Map([...instances].filter(([, owner]) => owner !== slot));
  if (next.size === instances.size) return Promise.resolve();
  instances = next;
  return save();
}
