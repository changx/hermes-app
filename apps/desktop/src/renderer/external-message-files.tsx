import { useEffect, useRef, useState } from 'react';
import { attachmentsWithoutFiles, externalFileCard, externalFileSize, externalFileVersion, type ExternalFile } from '../../../../packages/client/src/externalChat';
import type { DesktopAttachment } from '../shared/desktop-api';
import { AttachmentView } from './attachment-view';
import { ThumbnailFace } from './attachment-thumbnail';

type FetchFile = (command: string) => Promise<string | undefined>;
const fetchFile: FetchFile = command => window.hermesDesktop.fetchExternalFile(command);

/** Only mounted for bridged main Sessions. An attached item uses the ordinary attachment UI, once, at this position. */
export function ExternalMessageFiles({ files, attachments, disabled, onFetch = fetchFile }: {
  files?: readonly ExternalFile[]; attachments: readonly DesktopAttachment[]; disabled?: boolean; onFetch?: FetchFile;
}) {
  return <>{files?.map(file => <ExternalFileCard key={file.key} file={file} attachment={attachments.find(a => a.id === file.attachment_id)} disabled={disabled} onFetch={onFetch} />)}
    {attachmentsWithoutFiles(attachments, files).map(attachment => <AttachmentView key={attachment.id} attachment={attachment} />)}</>;
}

function ExternalFileCard({ file, attachment, disabled, onFetch }: { file: ExternalFile; attachment?: DesktopAttachment; disabled?: boolean; onFetch: FetchFile }) {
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
      // Success waits for the authoritative state, not a timer or the receipt alone.
      if (error) { asking.current = false; setFeedback({ version, error }); }
    };
    void onFetch(file.command).then(finish, () => finish('The file could not be downloaded. Try again.'));
  };
  if (file.state === 'attached' && attachment) return <AttachmentView attachment={attachment} />;
  return <div className="attachment-card external-file-card" data-file-key={file.key} data-file-state={view.state} aria-busy={view.state === 'fetching'}>
    <div className="attachment-row">
      <ThumbnailFace name={file.name} mime={file.mime} />
      <div className="attachment-info"><span className="attachment-name">{file.name}</span><span className="attachment-size">{externalFileSize(file.size)}</span></div>
      {view.action && <div className="attachment-actions"><button type="button" disabled={disabled} aria-label={`${view.action}: ${file.name}`} onClick={press}>{view.action}</button></div>}
    </div>
    {view.status && <p className={`external-file-status${view.state === 'failed' ? ' external-file-error' : ''}`} role={view.state === 'failed' ? 'alert' : 'status'}>
      {view.state === 'fetching' && <span className="conversation-loading-spinner" aria-hidden="true" />}{file.state === 'attached' ? 'Attachment unavailable for now' : view.status}
    </p>}
  </div>;
}
