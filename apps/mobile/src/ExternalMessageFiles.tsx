import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { SymbolView } from 'expo-symbols';
import { Text } from './FontSize';
import type { Attachment } from '../../../packages/client/src/index';
import { attachmentsWithoutFiles, externalFileCard, externalFileSize, externalFileVersion, type ExternalFile } from '../../../packages/client/src/externalChat';
import { externalFileTypeLabel } from './attachmentHelpers';

type FetchFile = (command: string) => Promise<string | undefined>;
/** Mounted at the attachment position only for bridged main Sessions. Normal attachments keep their own viewer/actions. */
export function ExternalMessageFiles({ items, attachments = [], disabled, onFetch, renderAttachment }: {
  items?: readonly ExternalFile[]; attachments?: readonly Attachment[]; disabled?: boolean; onFetch: FetchFile;
  renderAttachment: (attachment: Attachment) => React.ReactNode;
}) {
  return <>{items?.map(file => <ExternalFileCard key={file.key} file={file} attachment={attachments.find(a => a.id === file.attachment_id)} disabled={disabled} onFetch={onFetch} renderAttachment={renderAttachment} />)}
    {attachmentsWithoutFiles(attachments, items).map(attachment => <React.Fragment key={attachment.id}>{renderAttachment(attachment)}</React.Fragment>)}</>;
}

function ExternalFileCard({ file, attachment, disabled, onFetch, renderAttachment }: {
  file: ExternalFile; attachment?: Attachment; disabled?: boolean; onFetch: FetchFile; renderAttachment: (attachment: Attachment) => React.ReactNode;
}) {
  const version = externalFileVersion(file);
  const [feedback, setFeedback] = useState<{ version: string; pending?: boolean; error?: string }>();
  const current = useRef(version), asking = useRef(false), alive = useRef(true), attempt = useRef(0);
  current.current = version;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { ++attempt.current; asking.current = false; setFeedback(undefined); }, [version]);
  const local = feedback?.version === version ? feedback : undefined;
  const view = externalFileCard(file, local?.pending, local?.error);
  const press = () => {
    if (disabled || asking.current || !view.action || !file.command) return;
    asking.current = true;
    const token = ++attempt.current;
    setFeedback({ version, pending: true });
    const finish = (error?: string) => {
      if (!alive.current || current.current !== version || attempt.current !== token) return;
      // A successful receipt does not attach the file: wait for the bridge's state, without a timeout guess.
      if (error) { asking.current = false; setFeedback({ version, error }); }
    };
    void onFetch(file.command).then(finish, () => finish('The file could not be downloaded. Try again.'));
  };
  if (file.state === 'attached' && attachment) return <>{renderAttachment(attachment)}</>;
  return <View testID={`external-file-${file.key}`} style={s.card} accessibilityState={{ busy: view.state === 'fetching' }}>
    <View style={s.row}>
      <View style={s.icon} accessibilityLabel={`File type: ${externalFileTypeLabel(file)}`}>
        <SymbolView name={{ ios: 'doc', android: 'description' }} size={24} tintColor="#607187" fallback={null} />
        <Text style={s.type}>{externalFileTypeLabel(file)}</Text>
      </View>
      <View style={s.info}><Text style={s.name} numberOfLines={2}>{file.name}</Text><Text style={s.detail}>{externalFileSize(file.size)}</Text></View>
      {!!view.action && <Pressable testID={`external-file-action-${file.key}`} accessibilityRole="button" accessibilityLabel={`${view.action}: ${file.name}`} accessibilityState={{ disabled: !!disabled }} disabled={!!disabled} onPress={press} style={[s.button, disabled && s.disabled]}><Text style={s.buttonText}>{view.action}</Text></Pressable>}
    </View>
    {!!view.status && <View style={s.status}>
      {view.state === 'fetching' && <ActivityIndicator size="small" color="#607187" accessibilityLabel="Downloading file" />}
      <Text accessibilityRole={view.state === 'failed' ? 'alert' : undefined} accessibilityLiveRegion="polite" style={[s.detail, view.state === 'failed' && s.error]}>{file.state === 'attached' ? 'Attachment unavailable for now' : view.status}</Text>
    </View>}
  </View>;
}

const s = StyleSheet.create({
  card: { marginVertical: 8, padding: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: '#ccd5e0', borderRadius: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  icon: { width: 40, alignItems: 'center', gap: 2 },
  type: { fontSize: 9, color: '#607187', fontWeight: '600' },
  info: { flex: 1, minWidth: 0, gap: 3 },
  name: { fontSize: 14, fontWeight: '600', color: '#24364b' },
  detail: { fontSize: 12, color: '#607187', flexShrink: 1 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 6 },
  button: { minHeight: 36, justifyContent: 'center', paddingHorizontal: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: '#c3cedc', borderRadius: 7 },
  buttonText: { fontSize: 13, color: '#2b4e81', fontWeight: '600' },
  disabled: { opacity: 0.5 },
  error: { color: '#b42318' },
});
