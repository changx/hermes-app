/**
 * Push notifications sent by the Hermes App plugin directly to APNs (plugin
 * `push.py`, capability `push`). Pure helpers shared by the clients; the phone
 * app owns the device token and the presentation rules.
 */

/** The server's push target from `GET /v1/capabilities`. */
export type PushTarget = Readonly<{ instance: string; topic: string }>;

/** What a notification names: a Thread on the connection whose plugin has `instance`. */
export type PushEvent = Readonly<{ event: string; kind: string; instance: string; thread: string }>;

const INSTANCE = /^in_[0-9a-f]{24}$/;
const TOPIC = /^[A-Za-z0-9.-]{1,155}$/;
const THREAD = /^[A-Za-z0-9_-]{1,128}$/;

export function parsePushTarget(value: unknown): PushTarget | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { instance, topic } = value as { instance?: unknown; topic?: unknown };
  return typeof instance === 'string' && INSTANCE.test(instance) && typeof topic === 'string' && TOPIC.test(topic)
    ? { instance, topic } : undefined;
}

/** The `hermes` part of a notification payload, or null when it is not ours or malformed. */
export function parsePushEvent(value: unknown): PushEvent | null {
  if (!value || typeof value !== 'object') return null;
  const { v, event, kind, instance, thread } = value as Record<string, unknown>;
  if (v !== 1 || typeof event !== 'string' || !event || event.length > 300 || typeof kind !== 'string' || kind.length > 20
    || typeof instance !== 'string' || !INSTANCE.test(instance) || typeof thread !== 'string' || !THREAD.test(thread)) return null;
  return { event, kind, instance, thread };
}

/** A visible Session page: the connection slot and the Thread it shows. */
export type VisibleSession = Readonly<{ connection: string; thread: string }> | null;

/**
 * Foreground rule (docs/push-notification-design.md): no banner and no sound only
 * while the app is active AND the target Session is the visible page of the same
 * connection. Every other case shows the notification, approvals included.
 */
export function showsInForeground(active: boolean, visible: VisibleSession, target: { connection: string | null; thread: string }): boolean {
  if (!active || !visible || target.connection === null) return true;
  return !(visible.connection === target.connection && visible.thread === target.thread);
}
