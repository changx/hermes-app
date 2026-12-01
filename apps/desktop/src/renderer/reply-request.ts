/**
 * Reply to a chat message of a bridged Session (docs/external-chat.md): the message's Reply
 * button asks, the composer of the same page answers by putting `#12 ` before its draft.
 * Each Session page is its own renderer, so a page holds one composer.
 */
const listeners = new Set<(id: number) => void>();
export function onReplyRequest(listener: (id: number) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const requestReply = (id: number): void => { for (const listener of [...listeners]) listener(id); };
