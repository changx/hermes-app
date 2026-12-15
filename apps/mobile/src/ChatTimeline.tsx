import React, { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Alert, AppState, Keyboard, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View, type ViewInstance } from 'react-native';
import { Text, TextInput, useFontSize } from './FontSize';
import type { LayoutChangeEvent } from 'react-native';
import { KeyboardChatScrollView, KeyboardGestureArea, KeyboardStickyView, useKeyboardHandler, useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import { keyboardTrace, uploadKeyboardTrace } from './keyboardTrace';
import { runOnJS, useSharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BlurTargetView, BlurView } from 'expo-blur';
import type { Interaction, Receipt, VaultPrompt, VaultPromptAnswer } from '../../../packages/client/src/index';
import { VaultPromptCard, type VaultAnswerResult } from './VaultPromptCard';
import { agentOutputAdded, appendedAtEnd, scrollStateFromEvent, type ScrollGeometry, type TimelinePosition, type TimelineRow } from './timeline';

import { MessageContent, copyMessageText } from './MessageContent';
import { WorkChevron } from './WorkChevron';
import { MessageTime } from './MessageTime';
import { accessibleMessageTime, validTimestampSeconds } from './messageTime.ts';
import { externalTimedLines } from '../../../packages/client/src/externalChat';
import { lineClock } from '../../../packages/client/src/chatPresentation';
import { ComposerCard, ComposerSendButton } from './ComposerCard';
import { ExternalMark } from './ExternalMark';
import type { ExternalAutoReply, ExternalTarget } from '../../../packages/client/src/externalChat';
import { AutoReplyButton } from './AutoReplyButton';
import { SuggestionButton } from './SuggestionButton';
import { useMemberMentions, type LoadMentionMembers } from './MemberMentions';
import { reuseWorkViews, workGroups, workIsExpanded, type WorkChoice, type WorkGroupView } from '../../../packages/client/src/workPresentation';
import { hasRunningReceipt } from './receiptState';
import { earlierStart, nearTop, targetStart, windowStart, type TimelineWindow } from '../../../packages/client/src/timelineWindow';
import { chatDateSeparators, hasWaitingRequest, needsWorkPlaceholder, processingWarning } from '../../../packages/client/src/chatPresentation';
import { failedMessageId, confirmFailedMessageDelete } from './failedMessageActions';
import { MessageCopyButton, MessageToolbar, SideMark, type MessageActions, type SideChatRow } from './MessageToolbar';
import { useSessionNavigation } from './sessionNavigation';

/** Notice text with its Markdown session links (e.g. a branch link) as tappable spans. */
const noticeLink = /\[([^\]\n]{1,300})\]\((hermesapp:\/\/session\/[^)\s]{1,400})\)/g;
function NoticeText({ text }: { text: string }) {
  const navigation = useSessionNavigation();
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const match of text.matchAll(noticeLink)) {
    if (match.index > at) parts.push(text.slice(at, match.index));
    const href = match[2];
    parts.push(<Text key={match.index} accessibilityRole="link" style={styles.noticeLink} onPress={() => navigation.link(href)}>{match[1]}</Text>);
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return <Text style={styles.systemNoticeText}>{parts}</Text>;
}
const noticeLabel = (text: string) => text.replace(noticeLink, '$1');


const action = (title: string, onPress: () => void, disabled = false, muted = false) => <Pressable accessibilityRole="button" accessibilityLabel={title} disabled={disabled} onPress={onPress} style={[styles.action, muted && styles.muted, disabled && styles.disabled]}><Text style={[styles.actionText, muted && styles.mutedText]}>{title}</Text></Pressable>;
const MessageRow = memo(function MessageRow({ row, onCancel, onDeleteFailed, onRetryFailed, busy, renderAttachments, highlighted, work, workExpanded = true, onWorkToggle, actions, canRetry = false, running = false, sides }: { row: TimelineRow; onCancel: (receipt: Receipt) => void; onDeleteFailed?: (id: string) => void; onRetryFailed?: (id: string) => void; busy: boolean; renderAttachments?: (row: TimelineRow) => React.ReactNode; highlighted?: boolean; work?: WorkGroupView; workExpanded?: boolean; onWorkToggle?: (group: WorkGroupView, expanded: boolean) => void; actions?: MessageActions; canRetry?: boolean; running?: boolean; /** This message's side chats (anchor mark). */ sides?: readonly SideChatRow[] }) {
  const own = row.role === 'user';
  const revealed = useRef({ key: row.key, value: false });
  const timedLines = useMemo(() => row.role === 'assistant' ? externalTimedLines(row.text, row.lineTimes) : undefined, [row.role, row.text, row.lineTimes]);
  if (revealed.current.key !== row.key) revealed.current = { key: row.key, value: false };
  if (!work || workExpanded) revealed.current.value = true;
  if (row.displayKind === 'system_notice') return <View accessible={!row.text.includes('](hermesapp://')} accessibilityLabel={`System notice: ${noticeLabel(row.text)}`} style={styles.systemNotice}>
    <NoticeText text={row.text} /><MessageTime seconds={row.timestamp} />
  </View>;
  const toolsOnly = row.role === 'assistant' && !row.text.trim() && !!row.toolCalls?.length;
  const finalReply = row.role === 'assistant' && row.displayKind === 'final';
  const failedId = failedMessageId(row);
  const warning = row.reaction && ['Awaiting approval', 'Awaiting your answer'].includes(row.reaction.label) ? row.reaction.label : processingWarning(row.receipt?.state, row.receipt?.processing);
  const messageStyle = own ? styles.userMessageBubble : row.role === 'assistant' ? [styles.agentMessage, toolsOnly && styles.toolMessage, finalReply && styles.finalReply] : styles.bubble;
  const contentStyle = work && !workExpanded ? [messageStyle, styles.workHidden] : messageStyle;
  const content = <View accessibilityElementsHidden={!!work && !workExpanded} importantForAccessibility={work && !workExpanded ? 'no-hide-descendants' : 'auto'} style={highlighted ? [contentStyle, { backgroundColor: '#d9eaff' }] : contentStyle}>
    {!own && row.role !== 'assistant' && !row.continuation && <View style={styles.byline}><MessageTime seconds={row.timestamp} /></View>}
    {revealed.current.value && (timedLines
      ? <View testID="external-lines">{timedLines.map((line, index) => <View key={index} style={styles.externalLine}>
        <View style={styles.externalLineText}><MessageContent key={`${row.key}:${index}`} resourceId={`${row.key}:${index}`} text={line.text} /></View>
        {line.at !== undefined && <Text testID="external-line-time" accessibilityLabel={`Sent ${accessibleMessageTime(line.at)}`} style={styles.externalLineTime}>{lineClock(line.at, row.timestamp)}</Text>}
      </View>)}</View>
      : <MessageContent key={row.key} resourceId={row.key} text={row.text} toolCalls={row.role === 'assistant' ? row.toolCalls : undefined} canExpand={row.role === 'assistant'} lines={row.displayKind === 'direct'} pending={own && !!row.optimistic && row.status !== 'accepted'} />)}
    {revealed.current.value && finalReply && row.refSeq !== undefined && !!actions && <MessageToolbar row={row} actions={actions} canRetry={canRetry} running={running} />}
    {!!sides?.length && !!actions?.openSides && <SideMark sides={sides} onOpen={actions.openSides} />}
    {own && !!row.feedback && <Text accessibilityLabel={`Feedback after receipt: ${row.feedback}`} style={styles.feedback}>{row.feedback}</Text>}
    {!!row.sendError && <Text accessibilityLiveRegion="polite" style={styles.sendError}>{row.sendError}</Text>}
    {!!failedId && <View style={styles.failedActions}>
      {!!onRetryFailed && action('Retry', () => onRetryFailed(failedId), busy)}
      {!!row.text && action('Copy', () => copyMessageText(row.text))}
      {!!onDeleteFailed && action('Delete', () => confirmFailedMessageDelete(row, onDeleteFailed, Alert.alert), busy)}
    </View>}
    {revealed.current.value && (renderAttachments ? renderAttachments(row) : row.attachments?.map(a => <Text key={a.id} style={styles.attachment}>Attachment: {a.name || 'Unnamed attachment'} ({a.state === 'available' ? 'Available' : 'Unavailable for now'})</Text>))}
    {revealed.current.value && row.role === 'assistant' && !toolsOnly && !timedLines && validTimestampSeconds(row.timestamp) && <View testID="agent-message-time" style={styles.agentMessageTime}><MessageTime seconds={row.timestamp} clockOnly /></View>}
    {!!warning && <View style={styles.messageWarning}>
      <Text accessibilityLiveRegion="polite" style={styles.sendError}>{warning}</Text>
    </View>}
    {/* Cancel sits in the time row. Its space is always reserved (an invisible placeholder when not queued),
        so the bubble keeps the same width and height when Cancel appears or disappears, even for short text. */}
    {own && <View testID="user-message-time" style={styles.messageTime}>{row.receipt?.state === 'queued'
      ? <Pressable testID="user-message-cancel" accessibilityRole="button" accessibilityLabel="Cancel queued message" disabled={busy} hitSlop={8} onPress={() => onCancel(row.receipt!)} style={styles.inlineCancel}><Text style={styles.cancelText}>Cancel</Text></Pressable>
      : <View testID="user-message-cancel-slot" pointerEvents="none" accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.inlineCancel, styles.cancelSlot]}><Text style={styles.cancelText}>Cancel</Text></View>}{!!row.text && !failedId && <MessageCopyButton text={row.text} />}{row.sentId !== undefined && <Text testID="user-message-sent" accessibilityLabel={`Sent as message ${row.sentId}`} style={styles.sentMark}>#{row.sentId}</Text>}<MessageTime seconds={row.timestamp} clockOnly /></View>}
  </View>;
  return <>{work?.key === row.key && <View style={styles.workHeading}><Pressable accessibilityRole="button" accessibilityLabel={work.label} accessibilityState={{ expanded: workExpanded }} onPress={() => onWorkToggle?.(work, !workExpanded)} style={styles.workToggle}><Text style={styles.workLabel}>{work.label}</Text><WorkChevron expanded={workExpanded} /></Pressable></View>}{own ? <View style={styles.userMessageRow}>{!!row.sender && <Text testID="user-message-sender" style={styles.senderLabel}>{row.sender}</Text>}{content}</View> : content}</>;
}, (prev, next) => prev.actions === next.actions && prev.sides === next.sides && prev.canRetry === next.canRetry && prev.running === next.running && prev.work === next.work && prev.workExpanded === next.workExpanded && prev.onWorkToggle === next.onWorkToggle && prev.highlighted === next.highlighted && prev.renderAttachments === next.renderAttachments && prev.busy === next.busy && prev.onDeleteFailed === next.onDeleteFailed && prev.onRetryFailed === next.onRetryFailed && prev.onCancel === next.onCancel && prev.row.receipt?.state === next.row.receipt?.state && prev.row.receipt?.processing === next.row.receipt?.processing && prev.row.key === next.row.key && prev.row.text === next.row.text && prev.row.sentId === next.row.sentId && prev.row.sender === next.row.sender && prev.row.displayKind === next.row.displayKind && prev.row.model === next.row.model && prev.row.timestamp === next.row.timestamp && prev.row.toolCalls === next.row.toolCalls && prev.row.continuation === next.row.continuation && prev.row.status === next.row.status && prev.row.optimistic === next.row.optimistic && prev.row.refSeq === next.row.refSeq && prev.row.reactionSlot === next.row.reactionSlot && prev.row.reaction?.label === next.row.reaction?.label && prev.row.feedback === next.row.feedback && prev.row.sendError === next.row.sendError && prev.row.attachments === next.row.attachments && prev.row.files === next.row.files && prev.row.lineTimes === next.row.lineTimes && prev.row.actions === next.row.actions);

export interface ChatTimelineHandle { followLatest(animate?: boolean): void; pasteText(text: string): void; /** Put the cursor in the message field (after a Reply). */ focusComposer(): void }
type ScrollTarget = { scrollToEnd(options: { animated: boolean }): void; scrollTo(options: { y: number; animated: boolean }): void };
interface Props {
  active: boolean;
  threadId: string;
  rows: TimelineRow[];
  targetRef?: number;
  onLatest?(): void;
  locatingMessage?: string;
  onLocateNext?: () => void;
  locatingBusy?: boolean;
  position?: Pick<TimelinePosition, 'following'>;
  onVisibleRefs?(refs: number[]): void;


  text: string;
  onText(value: string): void;
  onSend(): void;
  composerError?: string;
  composerAccessory?: (parts: ComposerParts, onHeight: (height: number) => void) => React.ReactNode;
  typingIndicator?: React.ReactNode;
  attachmentCount?: number;
  attachmentsBusy?: boolean;
  renderAttachments?: (row: TimelineRow) => React.ReactNode;

  receipts: Receipt[];
  interactions: Interaction[];
  answers: Record<string, string>;
  onAnswerText(id: string, value: string): void;
  onAnswer(item: Interaction, choice: string): void;
  /** Open vault prompts of this conversation (save a login, enter a one-time code). */
  vaultPrompts?: VaultPrompt[];
  onVaultAnswer?(prompt: VaultPrompt, answer: VaultPromptAnswer): Promise<VaultAnswerResult | void>;
  onCancel(receipt: Receipt): void;
  onDeleteFailed?(clientMessageId: string): void;
  onRetryFailed?(clientMessageId: string): void;
  onStop(): void;
  busy: boolean;
  /** Toolbar under each final reply; Retry only on the latest one. */
  messageActions?: MessageActions;
  /** Side chats by anchor message (docs/side-chat.md); each list keeps its identity while unchanged. */
  sides?: ReadonlyMap<number, readonly SideChatRow[]>;
  /** Bridged session (docs/external-chat.md): the outside chat that gets what the user types. */
  composerTarget?: ExternalTarget;
  /** Only capable group main Threads provide this connection-scoped, cached loader. */
  loadMentionMembers?: LoadMentionMembers;
  /** Bridged session whose bridge reports it: the chat's auto-reply state, shown as a switch beside the target. */
  autoReply?: ExternalAutoReply;
  /** Offline: the switch shows and cannot be pressed. */
  autoReplyDisabled?: boolean;
  /** `true`/`false` = on/off; a string = a reply mode id (docs/external-chat.md). */
  onAutoReply?(choice: boolean | string): Promise<void>;
  /** Assist mode: suggested replies wait in a side chat; the entry beside the switch opens it. */
  suggestion?: Readonly<{ label: string; threadId: string }>;
  onSuggestion?(threadId: string): void;
}
/** The input keeps one tree position; the accessory places it in a ComposerCard. */
export type ComposerParts = { input: React.ReactNode; send: React.ReactNode; expanded: boolean; onPressField: () => void };
const rowKey = (row: TimelineRow) => row.key;
const MAINTAIN_POSITION = { minIndexForVisible: 0 } as const;
export const ChatTimeline = forwardRef<ChatTimelineHandle, Props>(function ChatTimeline(props, ref) {
  const { rows, position } = props;
  const { scale } = useFontSize();
  const { fontScale } = useWindowDimensions();
  const composerLineHeight = Platform.OS === 'ios' ? 22 : 19;
  const composerMaxHeight = composerLineHeight * scale * fontScale * 6;
  const [workChoices, setWorkChoices] = useState<Record<string, WorkChoice>>({});
  const workMessages = useMemo(() => rows.map(row => ({ key: row.key, role: row.role, kind: row.displayKind, seconds: row.timestamp,
    waiting: row.role === 'user' && (row.optimistic && ['queued', 'sending', 'ambiguous'].includes(row.status ?? '') || !!row.receipt && ['queued', 'running'].includes(row.receipt.state) && (row.receipt.processing == null || row.receipt.processing === 'running')) })), [rows]);
  const paused = props.interactions.some(interaction => interaction.thread_id === props.threadId && interaction.state === 'pending') ||
    !!props.vaultPrompts?.some(prompt => prompt.thread_id === props.threadId);
  const running = !paused && (hasRunningReceipt(props.threadId, props.receipts) || hasWaitingRequest(workMessages));
  const groups = useMemo(() => workGroups(workMessages, running), [workMessages, running]);
  // Rows receive views with stable identities; MessageRow compares `work` by identity.
  const previousViews = useRef<ReadonlyMap<string, WorkGroupView>>(new Map());
  const workViews = useMemo(() => reuseWorkViews(previousViews.current, groups), [groups]);
  previousViews.current = workViews;
  // Retry re-runs only the latest turn (core /retry): the last final reply with no later input.
  const retryKey = (() => {
    for (let i = rows.length - 1; i >= 0; i--) {
      if (rows[i].role === 'user') return undefined;
      if (rows[i].role === 'assistant' && rows[i].displayKind === 'final') return rows[i].key;
    }
    return undefined;
  })();
  const dateSeparators = chatDateSeparators(workMessages);
  const awaitingWork = !paused && !props.locatingBusy && needsWorkPlaceholder(workMessages, groups, running);
  const onWorkToggle = useCallback((group: WorkGroupView, expanded: boolean) => setWorkChoices(old => ({ ...old, [`${props.threadId}:${group.key}`]: { completion: group.completion, expanded } })), [props.threadId]);
  const [highlightedRef, setHighlightedRef] = useState(props.targetRef);
  const [highlightVisible, setHighlightVisible] = useState(false);
  const sourceTarget = useRef(props.targetRef);
  useEffect(() => { if (highlightedRef === undefined || !highlightVisible) return; const timer = setTimeout(() => setHighlightedRef(undefined), 2400); return () => clearTimeout(timer); }, [highlightedRef, highlightVisible]);
  const { bottom } = useSafeAreaInsets();

  const dockHeight = useRef(0);
  const [composerHeight, setComposerHeight] = useState(0);
  // KeyboardGestureArea `offset` becomes an invisible input accessory view on
  // the iOS keyboard (keyboard-controller KeyboardAreaExtender). Changing it
  // while the keyboard is open resizes the keyboard, and a line wrap in the
  // composer did exactly that: the dock then dropped to the bottom behind the
  // keyboard. The offset follows the composer only while no keyboard is shown.
  const [gestureOffset, setGestureOffset] = useState(0);
  const keyboardShown = useRef(false);
  const composerHeightRef = useRef(0);
  composerHeightRef.current = composerHeight;
  useEffect(() => { if (!keyboardShown.current) setGestureOffset(composerHeight); }, [composerHeight]);
  const markKeyboardShown = useCallback((shown: boolean) => {
    keyboardShown.current = shown;
    if (!shown) setGestureOffset(composerHeightRef.current);
  }, []);
  const [latestRowHeight, setLatestRowHeight] = useState(0);
  const composerID = `composer-${props.threadId}`;
  const composerInput = useRef<React.ElementRef<typeof TextInput>>(null);
  const [inputFocused, setInputFocused] = useState(false);
  // The dock follows the keyboard only while one of its inputs owns it. If
  // keyboard-controller misses a hide (for example one that happens while the
  // App is not in foreground), its height keeps the open value and the dock would
  // stay where the keyboard was. Once no dock input has focus, any settled-hide
  // signal puts the dock back at the bottom.
  const focusedDockInputs = useRef(new Set<string>());
  const [dockFollowsKeyboard, setDockFollowsKeyboard] = useState(true);
  const dockInputFocus = useCallback((id: string, focused: boolean) => {
    if (focused) { focusedDockInputs.current.add(id); setDockFollowsKeyboard(true); }
    else focusedDockInputs.current.delete(id);
  }, []);
  const releaseDock = useCallback(() => { if (!focusedDockInputs.current.size) setDockFollowsKeyboard(false); }, []);
  const holdDock = useCallback(() => setDockFollowsKeyboard(true), []);
  // A settled or expired request can remove its focused answer field without a blur.
  useEffect(() => {
    const live = new Set(props.interactions.map(i => `answer:${i.id}`));
    for (const id of focusedDockInputs.current) if (id.startsWith('answer:') && !live.has(id)) focusedDockInputs.current.delete(id);
  }, [props.interactions]);
  const textSelection = useRef<{ start: number; end: number } | null>(null);
  const mentions = useMemberMentions(props.threadId, props.text, props.onText, props.loadMentionMembers,
    props.active && !props.busy && !props.attachmentsBusy, inputFocused);
  const reportedInset = useRef(0);
  // Temporary diagnostic (keyboardTrace.ts): library keyboard values and the dock's window position.
  const libraryKeyboard = useReanimatedKeyboardAnimation();
  const dockView = useRef<ViewInstance | null>(null);
  const dockFollowsRef = useRef(true);
  const traceSample = useCallback((kind: string, extra?: Record<string, unknown>) => {
    if (!active.current) return;
    const metrics = Keyboard.isVisible() ? Keyboard.metrics() : undefined;
    const values = { ...extra, libH: libraryKeyboard.height.value, libP: libraryKeyboard.progress.value, follow: dockFollowsRef.current ? 1 : 0,
      focus: focusedDockInputs.current.size, rnVisible: Keyboard.isVisible() ? 1 : 0, rnY: metrics?.screenY, rnH: metrics?.height, app: AppState.currentState };
    const view = dockView.current;
    if (!view) { keyboardTrace(kind, values); return; }
    requestAnimationFrame(() => view.measureInWindow((_x: number, y: number, _width: number, height: number) => keyboardTrace(kind, { ...values, dockY: y, dockBottom: y + height })));
  }, [libraryKeyboard]);

  // One plain native ScrollView, no list virtualization. Render window
  // (docs/timeline-render-window.md): the page mounts the latest rows, then
  // earlier batches near the top; mounted rows stay mounted.
  const [mounted, setMounted] = useState<TimelineWindow>({ thread: '' });
  const lastStart = useRef(0);
  const start = windowStart(rows, rowKey, mounted, props.threadId, lastStart.current);
  lastStart.current = start;
  const startRef = useRef(start);
  startRef.current = start;
  // Native position keeping for rows mounted above the reader. It stays on once
  // this page has had unmounted rows, so the last batch is kept in place too.
  const windowed = useRef(false);
  if (start > 0) windowed.current = true;
  // Pin the first mounted row, so new rows at the end do not move the start.
  useEffect(() => { if (rows.length && (mounted.thread !== props.threadId || mounted.id === undefined)) setMounted({ thread: props.threadId, id: rows[start].key }); });
  // A source link opens an earlier message: mount it with some rows above it.
  useEffect(() => {
    if (!targetPending.current || sourceTarget.current === undefined) return;
    const at = targetStart(start, rows.findIndex(row => row.refSeq === sourceTarget.current));
    if (at !== undefined) setMounted({ thread: props.threadId, id: rows[at].key });
  });
  const mountEarlier = useCallback(() => {
    const at = startRef.current;
    if (at > 0) setMounted({ thread: props.threadId, id: rowsRef.current[earlierStart(at)].key });
  }, [props.threadId]);
  const visibleRows = start ? rows.slice(start) : rows;
  const list = useRef<ScrollTarget | null>(null);
  const visibleCallback = useRef(props.onVisibleRefs);
  visibleCallback.current = props.onVisibleRefs;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const rowFrames = useRef(new Map<string, { y: number; height: number }>());
  const lastVisible = useRef('');

  const following = useRef(position?.following ?? true);
  const [showLatest, setShowLatest] = useState(!following.current);
  const offset = useRef(0);
  const viewport = useRef(0), dragging = useRef(false), gestureMomentum = useRef(false), momentumEligible = useRef(false);
  const keyboardMoving = useRef(false);
  const nativeMoving = useSharedValue(false);
  const scrollGeometry = useRef<ScrollGeometry | null>(null);
  const reducedMotion = useRef(false);
  const motionForeground = useRef(AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
  // Source navigation scrolls once to the measured target row.
  const targetPending = useRef(props.targetRef !== undefined);
  // Hide the first frame until the initial bottom/target position is applied,
  // so the reader never sees the transcript start and then jump.
  const [positioned, setPositioned] = useState(false);
  const markPositioned = useCallback(() => setPositioned(true), []);
  useEffect(() => { if (positioned) return; const timer = setTimeout(markPositioned, 600); return () => clearTimeout(timer); }, [positioned, markPositioned]);

  const frame = useRef<number | null>(null);
  // Native-stack keeps the departing screen mounted during an interactive
  // swipe-back. Never address its scroll view once the route has lost focus.
  const active = useRef(props.active);
  active.current = props.active;
  const blurTarget = useRef<ViewInstance | null>(null);
  const followAnimation = useRef(false);
  const pendingFollow = useRef(false);

  const reportVisible = useCallback(() => {
    if (!viewport.current) return;
    const top = offset.current, end = top + viewport.current, refs: number[] = [];
    for (const row of rowsRef.current) {
      const box = rowFrames.current.get(row.key);
      if (!box || row.refSeq === undefined) continue;
      if (box.y + box.height > top && box.y < end) refs.push(row.refSeq);
    }
    if (sourceTarget.current !== undefined && refs.includes(sourceTarget.current)) setHighlightVisible(true);
    const signature = refs.join(',');
    if (signature === lastVisible.current) return;
    lastVisible.current = signature;
    visibleCallback.current?.(refs);
  }, []);
  const scrollToEnd = useCallback((animated: boolean) => {
    list.current?.scrollToEnd({ animated });
    setPositioned(true);
  }, []);
  const scheduleFollow = useCallback((animate = false) => {
    if (!active.current || !motionForeground.current) return;
    // Automatic content/geometry corrections must never inherit an older
    // animated jump. Only the caller that explicitly requests animation gets it.
    if (animate) followAnimation.current = true;
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      if (!active.current || !motionForeground.current || !following.current || dragging.current || gestureMomentum.current || momentumEligible.current) {
        pendingFollow.current = false;
        followAnimation.current = false;
        return;
      }
      if (keyboardMoving.current) { pendingFollow.current = true; return; }
      pendingFollow.current = false;
      const animated = followAnimation.current && !reducedMotion.current;
      followAnimation.current = false;
      scrollToEnd(animated);
    });
  }, [scrollToEnd]);
  const setKeyboardMoving = useCallback((moving: boolean) => {
    keyboardMoving.current = moving;
    if (!moving && pendingFollow.current) scheduleFollow();
  }, [scheduleFollow]);
  const onContentInsetChange = useCallback((insets: { bottom: number }) => {
    if (reportedInset.current === insets.bottom) return;
    reportedInset.current = insets.bottom;
    if (following.current) scheduleFollow();
  }, [scheduleFollow]);
  const traceController = useCallback((kind: string, height: number, progress: number, duration: number, target: number) => traceSample(kind, { h: height, p: progress, d: duration, t: target }), [traceSample]);
  useKeyboardHandler({
    onStart: e => { 'worklet'; runOnJS(traceController)('kcStart', e.height, e.progress, e.duration, e.target); if (e.height > 0) runOnJS(holdDock)(); if (!nativeMoving.value) { nativeMoving.value = true; runOnJS(setKeyboardMoving)(true); } },
    onInteractive: () => { 'worklet'; if (!nativeMoving.value) { nativeMoving.value = true; runOnJS(setKeyboardMoving)(true); } },
    onEnd: e => { 'worklet'; runOnJS(traceController)('kcEnd', e.height, e.progress, e.duration, e.target); runOnJS(markKeyboardShown)(e.height > 0); nativeMoving.value = false; runOnJS(setKeyboardMoving)(false); if (e.height <= 0) runOnJS(releaseDock)(); }
  }, [setKeyboardMoving, holdDock, releaseDock, traceController, markKeyboardShown]);
  // Diagnostic: every RN keyboard notification with its end frame. A hide after typing uploads the trace.
  useEffect(() => {
    const names = ['keyboardWillShow', 'keyboardDidShow', 'keyboardWillChangeFrame', 'keyboardDidChangeFrame', 'keyboardWillHide'] as const;
    const subs = names.map(name => Keyboard.addListener(name, e => {
      const end = e?.endCoordinates;
      traceSample(name, { y: end?.screenY, h: end?.height, w: end?.width, d: e?.duration });
    }));
    return () => subs.forEach(sub => sub.remove());
  }, [traceSample]);
  useEffect(() => { dockFollowsRef.current = dockFollowsKeyboard; traceSample('follow', { value: dockFollowsKeyboard ? 1 : 0 }); }, [dockFollowsKeyboard, traceSample]);
  // RN's own hide event is a second, independent signal for the same release.
  useEffect(() => { const sub = Keyboard.addListener('keyboardDidHide', e => {
    releaseDock();
    markKeyboardShown(false);
    traceSample('keyboardDidHide', { y: e?.endCoordinates?.screenY, h: e?.endCoordinates?.height, d: e?.duration });
    setTimeout(() => uploadKeyboardTrace('hide'), 200);
  }); return () => sub.remove(); }, [releaseDock, traceSample, markKeyboardShown]);
  useEffect(() => {
    let mounted = true;
    active.current = props.active;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (mounted) reducedMotion.current = value; }, () => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', value => { reducedMotion.current = value; });
    const app = AppState.addEventListener('change', state => {
      motionForeground.current = state === 'active';
      keyboardTrace('app', { state });
      if (state !== 'active') uploadKeyboardTrace('background');
      // A keyboard hide while the App is away can be lost.
      if (state === 'active') releaseDock();
      else {
        if (frame.current !== null) { cancelAnimationFrame(frame.current); frame.current = null; }
        dragging.current = false; gestureMomentum.current = false; momentumEligible.current = false;
        keyboardMoving.current = false; nativeMoving.value = false;
        pendingFollow.current = false; followAnimation.current = false;
      }
    });
    return () => { mounted = false; active.current = false; sub.remove(); app.remove(); if (frame.current !== null) cancelAnimationFrame(frame.current); };
  }, []);
  useEffect(() => {
    // A page returning to view may have missed a hide while it was covered.
    if (props.active) { releaseDock(); return; }
    dragging.current = false; gestureMomentum.current = false; momentumEligible.current = false;
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    keyboardMoving.current = false; nativeMoving.value = false;
    pendingFollow.current = false; followAnimation.current = false;
  }, [props.active]);
  const followLatest = useCallback((animate = true) => {
    if (!active.current) return;
    following.current = true; setShowLatest(false);
    // An explicit send/latest action overrides any older gesture momentum.
    dragging.current = false; gestureMomentum.current = false; momentumEligible.current = false;
    if (!animate) followAnimation.current = false;
    if (!keyboardMoving.current) scrollToEnd(animate && !reducedMotion.current);
    // The optimistic row and cleared composer can commit after this call.
    scheduleFollow(keyboardMoving.current && animate);
  }, [scheduleFollow, scrollToEnd]);
  useImperativeHandle(ref, () => ({ followLatest, pasteText(text: string) {
    const start = Math.min(textSelection.current?.start ?? props.text.length, props.text.length);
    const end = Math.max(start, Math.min(textSelection.current?.end ?? start, props.text.length));
    props.onText(props.text.slice(0, start) + text + props.text.slice(end));
    textSelection.current = { start: start + text.length, end: start + text.length };
  }, focusComposer() { textSelection.current = null; composerInput.current?.focus(); } }), [followLatest, props.text, props.onText]);
  const previousRows = useRef<readonly TimelineRow[]>([]);
  useEffect(() => {
    const before = previousRows.current;
    const firstHistory = before.length === 0 && rows.length > 0;
    const appended = appendedAtEnd(before.map(row => row.key), rows.map(row => row.key));
    const newOutput = agentOutputAdded(before, rows);
    previousRows.current = rows;
    const keys = new Set(rows.map(row => row.key));
    for (const key of rowFrames.current.keys()) if (!keys.has(key)) rowFrames.current.delete(key);
    // New output should appear at the tail without visibly scrolling the whole
    // conversation. Explicit send/latest actions remain animated.
    if ((newOutput || appended || firstHistory && sourceTarget.current === undefined) && following.current) scheduleFollow();
  }, [rows, scheduleFollow]);
  const onRowLayout = useCallback((row: TimelineRow, event: LayoutChangeEvent) => {
    const { y, height } = event.nativeEvent.layout;
    rowFrames.current.set(row.key, { y, height });
    if (targetPending.current && row.refSeq !== undefined && row.refSeq === sourceTarget.current && active.current) {
      targetPending.current = false;
      requestAnimationFrame(() => { list.current?.scrollTo({ y: Math.max(0, y - 12), animated: false }); setPositioned(true); });
    }
    reportVisible();
  }, [reportVisible]);

  const composerInputNode = <TextInput ref={composerInput} nativeID={composerID} accessibilityLabel="Message text" multiline
    // Fabric iOS: reset empty measurement without fixing font height.
    // Android setLines also fixes the widget's height, so leave it unset there.
    numberOfLines={Platform.OS === 'ios' && props.text.length === 0 ? 1 : undefined}
    onFocus={() => { dockInputFocus('composer', true); setInputFocused(true); traceSample('focus'); }} onBlur={() => { dockInputFocus('composer', false); setInputFocused(false); traceSample('blur'); }}
    style={[styles.composeInput, { lineHeight: composerLineHeight, maxHeight: composerMaxHeight }]} scrollEnabled underlineColorAndroid="transparent" placeholder={props.composerTarget?.placeholder ?? 'Message…'} value={props.text} onChangeText={value => { traceSample('text', { len: value.length, lines: value.split('\n').length }); mentions.onText(value); }} selection={mentions.selection} onSelectionChange={e => { const value = e.nativeEvent.selection; textSelection.current = value; mentions.onSelection(value); }} />;
  const composerParts: ComposerParts = { input: composerInputNode, expanded: inputFocused, onPressField: () => composerInput.current?.focus(),
    send: <ComposerSendButton onPress={props.onSend} disabled={props.busy || !!props.attachmentsBusy || (!props.text.trim() && !props.attachmentCount)} busy={props.busy} /> };
  return <KeyboardGestureArea style={styles.flex} interpolator="ios" textInputNativeID={composerID} offset={gestureOffset}>
    <BlurTargetView ref={blurTarget} collapsable={false} style={styles.flex}>
      <KeyboardChatScrollView ref={list as never} testID="chat-history" style={[styles.flex, !positioned && rows.length > 0 && styles.unpositioned]}
        automaticallyAdjustContentInsets={false} contentInsetAdjustmentBehavior="never"
        // RN 0.81+ otherwise loses drag touches in the contentInset/blank area.
        applyWorkaroundForContentInsetHitTestBug
        offset={bottom} keyboardLiftBehavior="whenAtEnd" onContentInsetChange={onContentInsetChange}
        maintainVisibleContentPosition={windowed.current ? MAINTAIN_POSITION : undefined}
        // "handled": a tap on blank space or plain text ends input and collapses
        // the composer; pressable controls (buttons, links, copy) keep the keyboard.
        contentContainerStyle={styles.messages} keyboardShouldPersistTaps="handled" keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'} alwaysBounceVertical={Platform.OS === 'ios'}
        onLayout={e => {
          if (!active.current) return;
          viewport.current = e.nativeEvent.layout.height;
          if (following.current) scheduleFollow();
          reportVisible();
        }}
        onContentSizeChange={(_, height) => {
          if (!active.current) return;
          // onScroll may already have reported this height. Always reconcile
          // the measured extent; scheduleFollow owns gesture/keyboard guards.
          if (following.current && height > 0) scheduleFollow();
          // A short page has no room to scroll up: mount earlier rows until it fills.
          if (startRef.current > 0 && nearTop(height - viewport.current, viewport.current)) mountEarlier();
        }}
        onScrollBeginDrag={() => {
          if (!active.current || !motionForeground.current) return;
          dragging.current = true; gestureMomentum.current = false; momentumEligible.current = false; followAnimation.current = false; pendingFollow.current = false;
        }}
        onMomentumScrollBegin={() => { gestureMomentum.current = momentumEligible.current; momentumEligible.current = false; }}
        onScrollEndDrag={e => {
          if (!active.current || !motionForeground.current || !dragging.current) return;
          dragging.current = false;
          momentumEligible.current = e.nativeEvent.contentOffset?.y >= 0 && Math.abs(e.nativeEvent.velocity?.y ?? 0) > 0.01;
        }}
        onMomentumScrollEnd={() => { gestureMomentum.current = false; momentumEligible.current = false; }}
        onScroll={e => {
          if (!active.current) return;
          const previousGeometry = scrollGeometry.current;
          const state = scrollStateFromEvent(following.current, offset.current, scrollGeometry.current, e.nativeEvent,
            (dragging.current || gestureMomentum.current) && !keyboardMoving.current && e.nativeEvent.contentOffset.y >= 0, reportedInset.current);
          offset.current = state.offset;
          viewport.current = state.geometry.viewport;
          scrollGeometry.current = state.geometry;
          const follow = props.onLatest ? false : state.following;
          if (follow !== following.current) { following.current = follow; setShowLatest(!follow); }
          if (following.current && previousGeometry && (previousGeometry.height !== state.geometry.height
            || previousGeometry.viewport !== state.geometry.viewport || previousGeometry.inset !== state.geometry.inset)) scheduleFollow();
          reportVisible();
          if (startRef.current > 0 && nearTop(state.offset, state.geometry.viewport)) mountEarlier();
        }} scrollEventThrottle={16}>
        {props.locatingMessage && <View style={styles.older}><Text style={styles.locating}>{props.locatingMessage}</Text>
          {props.onLocateNext && action('Keep looking', props.onLocateNext, props.locatingBusy, true)}</View>}
        {rows.length ? visibleRows.map(item => <View key={item.key} collapsable={false} onLayout={e => onRowLayout(item, e)}>
          {dateSeparators.has(item.key) && <View testID="chat-date-separator" style={styles.dateSeparator}><Text style={styles.dateLabel}>{dateSeparators.get(item.key)}</Text></View>}
          <MessageRow row={item} onCancel={props.onCancel} onDeleteFailed={props.onDeleteFailed} onRetryFailed={props.onRetryFailed} busy={props.busy} renderAttachments={props.renderAttachments}
            actions={props.messageActions} canRetry={item.key === retryKey} running={running || paused} sides={item.refSeq === undefined ? undefined : props.sides?.get(item.refSeq)}
            work={workViews.get(item.key)} workExpanded={!groups.has(item.key) || workIsExpanded(groups.get(item.key)!, workChoices[`${props.threadId}:${groups.get(item.key)!.key}`])} onWorkToggle={onWorkToggle}
            highlighted={highlightedRef !== undefined && item.refSeq === highlightedRef} />
        </View>)
          : props.locatingBusy ? <ConversationLoading active={props.active} /> : props.locatingMessage ? null : <Text style={styles.empty}>No messages yet</Text>}
        {awaitingWork && <View testID="awaiting-agent-work" style={styles.workHeading} accessibilityLiveRegion="polite"><View style={styles.workToggle}><Text style={styles.workLabel}>Working</Text><WorkChevron expanded /></View></View>}
      </KeyboardChatScrollView>

    </BlurTargetView>
    <KeyboardStickyView ref={dockView as never} testID="composer-dock" enabled={dockFollowsKeyboard} pointerEvents="box-none" style={{ marginTop: showLatest ? -latestRowHeight : 0, zIndex: 1 }} offset={{ opened: bottom }} onLayout={e => {
      if (!active.current) return;
      const height = e.nativeEvent.layout.height;
      if (dockHeight.current !== height) traceSample('dockLayout', { layoutH: height, layoutY: e.nativeEvent.layout.y, gestureOffset: keyboardShown.current ? 1 : 0 });
      if (dockHeight.current !== height) {
        const hadDock = dockHeight.current > 0;
        dockHeight.current = height;
        // A growing composer/controls shrinks the flex list; only follow if already at latest.
        if (hadDock && following.current && !keyboardMoving.current) scheduleFollow();
      }
    }}>
    {showLatest && <View pointerEvents="box-none" style={styles.latestRow} onLayout={e => setLatestRowHeight(e.nativeEvent.layout.height)}>
      <Pressable accessibilityRole="button" accessibilityLabel="Jump to latest ↓" onPress={() => props.onLatest ? props.onLatest() : followLatest()} style={styles.latest}>
        <Text style={styles.latestText}>↓</Text>
      </Pressable>
    </View>}
    {!!props.interactions.length && <ScrollView style={styles.interactions} keyboardShouldPersistTaps="handled">{props.interactions.map(i => <View key={i.id} style={styles.interaction}>
      <Text style={styles.controlText}>{i.kind === 'approval' ? 'Please confirm' : 'Please answer'} · {i.prompt}</Text>
      <View style={styles.controlRow}>{i.choices.map(choice => <React.Fragment key={choice}>{action(choice, () => props.onAnswer(i, choice), props.busy, true)}</React.Fragment>)}</View>
      {i.kind === 'clarify' && i.choices.length === 0 && <View style={styles.controlRow}>
        <TextInput accessibilityLabel="Your answer" style={[styles.input, styles.flex]} value={props.answers[i.id] || ''} onChangeText={value => props.onAnswerText(i.id, value)}
          onFocus={() => dockInputFocus(`answer:${i.id}`, true)} onBlur={() => dockInputFocus(`answer:${i.id}`, false)} />
        {action('Submit answer', () => props.onAnswer(i, (props.answers[i.id] || '').trim()), props.busy || !props.answers[i.id]?.trim())}
      </View>}
    </View>)}</ScrollView>}
    {!!props.vaultPrompts?.length && props.onVaultAnswer && <ScrollView style={styles.vaultPrompts} keyboardShouldPersistTaps="handled">{props.vaultPrompts.map(p =>
      <VaultPromptCard key={p.id} prompt={p} busy={props.busy} onAnswer={props.onVaultAnswer!} onFocusChange={dockInputFocus} />)}</ScrollView>}

    <View collapsable={false} style={styles.composerSurface}>
      {/* Reported iOS input blur persists despite sibling layers. Remove the
          native effect as a fallback; Android retains its existing blur. */}
      {Platform.OS === 'android' && <BlurView pointerEvents="none" blurTarget={blurTarget} blurMethod="dimezisBlurViewSdk31Plus" intensity={72} tint="systemMaterialLight" style={styles.composerBackdrop} />}
      <View collapsable={false} style={styles.composerForeground}>
      {!!props.composerError && <Text accessibilityLiveRegion="polite" style={styles.composerError}>{props.composerError}</Text>}
      {hasRunningReceipt(props.threadId, props.receipts) && <View style={styles.runningRow}>
        <View style={styles.runningIndicator}>{props.typingIndicator}</View>
        <Pressable accessibilityRole="button" accessibilityLabel="Stop" hitSlop={8} disabled={props.busy} onPress={props.onStop}
          style={({ pressed }) => [styles.statusStopButton, pressed && styles.statusStopPressed, props.busy && styles.disabled]}>
          <View style={styles.stopIcon} />
          <Text style={styles.stopText}>Stop</Text>
        </Pressable>
      </View>}
      {/* Always shown in a bridged session, so the dock keeps one height. */}
      {!!props.composerTarget && <View style={styles.targetRow}>
        <View testID="composer-target" accessible accessibilityRole="text" accessibilityLabel={props.composerTarget.hint} style={styles.target}>
          <ExternalMark />
          <Text numberOfLines={1} style={styles.targetName}>{props.composerTarget.label}</Text>
          <Text numberOfLines={1} style={styles.targetAccount}>{props.composerTarget.sender}</Text>
        </View>
        {!!props.suggestion && !!props.onSuggestion && <SuggestionButton label={props.suggestion.label} onOpen={() => props.onSuggestion!(props.suggestion!.threadId)} />}
        {!!props.autoReply && !!props.onAutoReply && <AutoReplyButton auto={props.autoReply} disabled={props.autoReplyDisabled} onSwitch={props.onAutoReply} />}
      </View>}
      {mentions.menu}
      {props.composerAccessory ? props.composerAccessory(composerParts, setComposerHeight)
        : <ComposerCard expanded={inputFocused} send={composerParts.send} onPressField={composerParts.onPressField}
          onLayout={e => setComposerHeight(e.nativeEvent.layout.height + 14)}>{composerInputNode}</ComposerCard>}
      </View>
    </View>
    </KeyboardStickyView>
  </KeyboardGestureArea>;
});

export function ConversationLoading({ active = true }: { active?: boolean }) {
  const [reduced, setReduced] = useState(true);
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled().then(value => { if (mounted) setReduced(value); }).catch(() => {});
    const motion = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    const app = AppState.addEventListener('change', state => setForeground(state === 'active'));
    return () => { mounted = false; motion.remove(); app.remove(); };
  }, []);
  return <View testID="conversation-loading" style={styles.loading} accessible accessibilityLabel="Loading messages…" accessibilityLiveRegion="polite" accessibilityState={{ busy: true }}>
    {reduced ? <View style={styles.loadingStatic} accessible={false} /> : <ActivityIndicator size="small" color="#697b90" animating={active && foreground} accessible={false} />}
    <Text style={styles.locating}>Loading messages…</Text>
  </View>;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  loading: { alignItems: 'center', justifyContent: 'center', padding: 28, gap: 12 },
  loadingStatic: { width: 18, height: 18, borderRadius: 9, borderWidth: 2, borderColor: '#697b90' },
  // Keep the real content height: growing short content to the viewport makes
  // the keyboard controller scroll empty space and push top-aligned rows away.
  messages: { paddingTop: 12, paddingBottom: 96 },
  unpositioned: { opacity: 0 },
  agentMessage: { alignSelf: 'stretch', minWidth: 0, marginHorizontal: 14, marginVertical: 5 },
  toolMessage: { marginVertical: 2 },
  finalReply: { marginHorizontal: 0, marginTop: 32, marginBottom: 8, paddingVertical: 12, paddingHorizontal: 14, backgroundColor: '#f7f5ef' },
  systemNotice: { alignSelf: 'center', maxWidth: '92%', marginHorizontal: 14, marginVertical: 5, paddingHorizontal: 11, paddingVertical: 7, borderRadius: 10, backgroundColor: '#edf2f8', flexDirection: 'row', alignItems: 'center', gap: 8 },
  systemNoticeText: { color: '#50647b', fontSize: 12, lineHeight: 17, flexShrink: 1 },
  noticeLink: { color: '#215ca7', textDecorationLine: 'underline' },
  userMessageRow: { alignSelf: 'stretch', minWidth: 0, marginHorizontal: 14 },
  senderLabel: { alignSelf: 'flex-end', color: '#6b7280', fontSize: 12, marginTop: 5, marginRight: 14 },
  composerError: { color: '#9d1b32', fontSize: 12, marginHorizontal: 14, marginTop: 8 },
  bubble: { backgroundColor: '#fff', padding: 13, marginHorizontal: 14, marginVertical: 5, borderRadius: 16, borderTopLeftRadius: 4, maxWidth: '90%', alignSelf: 'flex-start', borderWidth: 1, borderColor: '#e3e9f0' },
  // Shrink-wrap short content; longer messages wrap within the same 80% cap.
  // MessageContent list bodies retain an auto flex basis for intrinsic sizing.
  userMessageBubble: { alignSelf: 'flex-end', maxWidth: '80%', minWidth: 0, paddingVertical: 13, paddingHorizontal: 14, marginVertical: 5, borderRadius: 22, backgroundColor: '#f3f3f3' },
  workHeading: { marginHorizontal: 14, marginTop: 12, marginBottom: 8, paddingBottom: 10, borderBottomWidth: 1, borderBottomColor: '#dedede' },
  workToggle: { paddingVertical: 6, alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6 },
  workLabel: { color: '#727272', fontSize: 15 },
  workHidden: { display: 'none' },
  byline: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 }, attachment: { color: '#50647b', fontSize: 12, marginTop: 5 },
  messageTime: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', marginTop: 5 },
  agentMessageTime: { flexDirection: 'row', alignItems: 'center', marginTop: 4 },
  externalLine: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  externalLineText: { flex: 1, minWidth: 0 },
  externalLineTime: { color: '#697b90', fontSize: 12, lineHeight: 23, fontVariant: ['tabular-nums'] },
  dateSeparator: { alignItems: 'center', marginVertical: 16, marginHorizontal: 14 },
  dateLabel: { color: '#697b90', fontSize: 12 },
  failedActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  messageWarning: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginTop: 5 }, cancelText: { color: '#294e7b', fontSize: 12, lineHeight: 18 }, inlineCancel: { height: 18, justifyContent: 'center', marginLeft: 8, marginRight: 8 }, cancelSlot: { opacity: 0 }, sendError: { color: '#9d1b32', fontSize: 12, marginTop: 5 },
  feedback: { color: '#415b76', fontSize: 12, lineHeight: 18, marginTop: 7, flexShrink: 1 },
  action: { backgroundColor: '#285ea5', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, minHeight: 40, justifyContent: 'center', margin: 2 },
  muted: { backgroundColor: '#e7eef7' }, actionText: { color: '#fff', fontWeight: '600', fontSize: 13 }, mutedText: { color: '#294e7b' }, disabled: { opacity: 0.5 },
  older: { alignItems: 'center', padding: 12 }, locating: { color: '#566a81', lineHeight: 20, textAlign: 'center' }, empty: { textAlign: 'center', color: '#697b90', margin: 24 },
  // Overlap only this measured row with the list; keep it inside the dock hit bounds.
  latestRow: { backgroundColor: 'transparent', alignItems: 'flex-end', paddingHorizontal: 14, paddingVertical: 6 },
  latest: { minWidth: 40, minHeight: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: '#e7eef7' }, latestText: { color: '#294e7b', fontSize: 20 },
  controlRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 5 }, controlText: { color: '#233b56', fontSize: 13, flexShrink: 1 },
  interactions: { maxHeight: 170 },
  vaultPrompts: { maxHeight: 300 },
  interaction: { backgroundColor: '#fff7e6', paddingHorizontal: 14, paddingVertical: 9, borderTopWidth: 1, borderColor: '#efdfb8', gap: 5 },

  // Stop follows the running text as a quiet outlined pill.
  runningRow: { minHeight: 32, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 14, paddingRight: 10 },
  runningIndicator: { flexShrink: 1, minWidth: 0 },
  statusStopButton: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 26, paddingLeft: 9, paddingRight: 11, borderRadius: 13, borderWidth: 1, borderColor: '#d3dce8' },
  statusStopPressed: { backgroundColor: '#eef2f8', borderColor: '#c4d0e0' },
  stopIcon: { width: 8, height: 8, borderRadius: 2, backgroundColor: '#425874' },
  stopText: { color: '#425874', fontSize: 12, fontWeight: '600' },
  // Bridged session: the chat that gets the text, above the input card.
  targetRow: { minHeight: 26, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingLeft: 18, paddingRight: 14, paddingTop: 6 },
  target: { flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6 },
  targetName: { flexShrink: 1, minWidth: 0, color: '#425874', fontSize: 12, fontWeight: '600' },
  targetAccount: { flexShrink: 0, color: '#8a94a0', fontSize: 12 },
  sentMark: { color: '#8a94a0', fontSize: 12, lineHeight: 18, marginRight: 6, fontVariant: ['tabular-nums'] },
  composeInput: { padding: 0, color: '#1f2329' },
  // One shadow around the shared surface; blur never owns interactive content.
  composerSurface: { backgroundColor: 'rgba(248, 250, 253, 0.78)', boxShadow: '0 -4px 10px -4px rgba(23, 42, 64, 0.16)' },
  composerBackdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 0 },
  composerForeground: { zIndex: 1 },
  input: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#cdd7e3', borderRadius: 12, minHeight: 42, paddingHorizontal: 12, paddingVertical: 8, color: '#172a40' }
});
