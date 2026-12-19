import { useMemo, type CSSProperties } from 'react';
import type { SidebarCommand } from '../shared/desktop-api';
import { useDesktopSnapshot } from './desktop-store';
import { NavigationPanel, SidebarFooter } from './navigation-panel';
import { Icon } from './icons';

/** Must match FLOAT_SHADOW in src/main/sidebar-float.ts: the transparent strip right of the sidebar. */
const SHADOW = 16;

/**
 * The floating sidebar's page (docs/desktop-sidebar-float.md). It shows the same sidebar as the main window.
 * Dialogs (rename, labels, Project options, search) open in the main window; the main process hides this page first.
 */
export function FloatingSidebar() {
  const snapshot = useDesktopSnapshot();
  const draftThreads = useMemo(() => new Set(snapshot.draftThreadIds ?? []), [snapshot.draftThreadIds]);
  const command = (value: SidebarCommand) => void window.hermesDesktop.sidebarCommand?.(value).catch(() => {});
  return <div className="floating-sidebar" style={{ '--sidebar-width': `calc(100vw - ${SHADOW}px)` } as CSSProperties}>
    <aside className="sidebar native-sidebar floating-sidebar-panel" aria-label="Sidebar">
      <NavigationPanel snapshot={snapshot} draftThreads={draftThreads} onNewSession={id => void window.hermesDesktop.newTab(id || undefined).catch(() => {})}
        onEditLabels={thread => command({ kind: 'labels', threadId: thread.id })} onRename={thread => command({ kind: 'rename', threadId: thread.id })}
        onChannelOptions={id => command({ kind: 'project', channelId: id })} onCreateProject={() => command({ kind: 'create-project' })} onSearch={() => command({ kind: 'search' })} />
      <SidebarFooter snapshot={snapshot} onSettings={() => void window.hermesDesktop.openSettings().catch(() => {})} />
    </aside>
    <button type="button" className="sidebar-edge-toggle sidebar-icon-button" aria-label="Keep sidebar open" title="Keep sidebar open (⌘B)" onClick={() => command({ kind: 'pin' })}><Icon name="chevronRight" /></button>
  </div>;
}
