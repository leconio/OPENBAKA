import { t as tr } from '../../../../../packages/i18n/src/index.mjs';
import {
  conversationId,
  conversationTurns,
  currentConversationTask,
  recentConversations,
} from '../../../../../packages/shared/src/conversations.mjs';
import { useHost } from '../host/context.js';
import { useHostStore } from '../state/host.js';
import { useUiStore } from '../state/ui.js';
import { useWorkbenchStore } from '../state/workbench.js';
import { deviceName, ended, taskPhoneIds } from '../lib/helpers.js';
import { statusLabels } from '../ui/labels.js';
import { ActivityNav } from './task-activity.js';
import { Button, IconButton } from './button.js';
import { Icon } from './icon.js';
import { ContinueButton } from './phone-panel.js';
import { WindowChrome } from './window-chrome.js';
import { OnboardingPage } from '../pages/onboarding.js';
import { ActivityPage } from '../pages/activity.js';
import { AppExperiencesPage } from '../pages/app-experiences.js';
import { HistoryPage } from '../pages/history.js';
import { DevicesPage } from '../pages/devices.js';
import { SkillsPage } from '../pages/skills.js';
import { SchedulesPage } from '../pages/schedules.js';
import { ChannelsPage, ChannelDetailPage } from '../pages/channels.js';
import { SettingsPage, SettingsSectionPicker } from '../pages/settings.js';
import { WechatPage } from '../pages/wechat.js';
import { WorkbenchPage } from '../pages/workbench.js';
import { PhonePanel } from './phone-panel.js';

type NavItem = readonly [id: string, label: string, glyph: string];

const navItems = (): NavItem[] => [
  ['workbench', tr('desktop.workspace'), 'work'],
  ['history', tr('desktop.conversationHistory'), 'history'],
  ['activity', tr('desktop.activity.title'), 'pulse'],
  ['devices', tr('desktop.myDevices'), 'devices'],
  ['skills', tr('common.skill'), 'book'],
  ['channels', tr('common.channels'), 'apps'],
  ['schedules', tr('common.scheduledTasks'), 'calendar'],
  ['settings', tr('desktop.settings'), 'settings'],
];

const activeTask = (snapshot: any) =>
  (snapshot?.tasks || []).find(
    (task: any) => !ended(task) && !['queued', 'waiting_device'].includes(task.status),
  );

const onlinePhones = (snapshot: any) =>
  (snapshot?.devices || []).filter(
    (device: any) =>
      device.state === 'device' && !snapshot?.settings?.excludedDevices?.includes(device.serial),
  );

const channelPage = (page: string) => page === 'wechat' || page.startsWith('channel:');
const dataRecoveryRequired = (status?: string) => status === 'newer' || status === 'blocked';

function previewPhoneIds(snapshot: any) {
  const bound = snapshot?.manual && activeTask(snapshot) ? taskPhoneIds(activeTask(snapshot)) : null;
  return (snapshot?.devices || [])
    .filter((phone: any) => phone.state === 'device' && (!bound || bound.includes(phone.serial)))
    .map((phone: any) => phone.serial);
}

function viewedSerial(snapshot: any, previewSerial: string | null, ids = previewPhoneIds(snapshot)) {
  const preferred = snapshot?.manual ? snapshot.serial : previewSerial || snapshot?.serial;
  return ids.includes(preferred) ? preferred : ids[0] || null;
}

const freshFrame = (screen: any) => Date.now() - Date.parse(screen.capturedAt) < 15000;

function pageHeading(snapshot: any, page: string, current: any) {
  if (page === 'onboarding') return tr('desktop.onboarding.title');
  if (page === 'workbench')
    return conversationTurns(snapshot.tasks, current)[0]?.title || tr('common.newConversation');
  if (page === 'schedules') return tr('common.scheduledTasks');
  if (page === 'app-experiences') return tr('desktop.experienceLibrary');
  if (page === 'wechat') return tr('common.wechat');
  if (page.startsWith('channel:'))
    return snapshot.channels?.find((item: any) => item.id === page.slice(8))?.name || tr('common.channels');
  return navItems().find(([id]) => id === page)?.[1] || 'OPENBAKA';
}

function Sidebar() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const page = useUiStore((state) => state.page);
  const currentId = useWorkbenchStore((state) => state.currentId);
  const labels = statusLabels();
  const recent = recentConversations(snapshot.tasks).slice(0, 15);
  const selected = (id: string) =>
    page === id || (id === 'devices' && page === 'phone-control') || (id === 'channels' && channelPage(page));
  return (
    <aside className="sidebar" aria-label={tr('desktop.sidebar')}>
      {host.platform !== 'win32' ? (
        <div className="brand">
          <div className="brand-mark">
            <img src="../resources/icon.png" alt="" draggable={false} />
          </div>
          <span>
            <img
              className="brand-wordmark"
              src="../resources/wordmark.png"
              alt="OPENBAKA"
              draggable={false}
            />
          </span>
          <IconButton
            data-testid="sidebar"
            label={tr('desktop.collapseSidebar')}
            icon="panel"
            onClick={() => host.toggleSidebar()}
          />
        </div>
      ) : null}
      <div className="side-start">
        <Button
          label={tr('common.newConversation')}
          icon="edit"
          className="new-task"
          title={tr('common.newConversation')}
          data-testid="new"
          onClick={() => void host.newConversation().catch((error) => host.reportError(error))}
        />
      </div>
      <nav className="nav" aria-label={tr('desktop.mainNavigation')}>
        {navItems()
          .filter(([id]) => !['workbench', 'settings'].includes(id))
          .map(([id, label, glyph]) => {
            if (id === 'activity') return <ActivityNav key={id} />;
            const current = selected(id);
            return (
              <Button
                key={id}
                label={label}
                icon={glyph}
                variant={current ? 'active' : ''}
                title={label}
                data-testid={`nav:${id}`}
                aria-current={current ? 'page' : 'false'}
                onClick={() => void host.navigate(id).catch((error) => host.reportError(error))}
              />
            );
          })}
      </nav>
      <div className="side-label">{tr('desktop.recentConversations')}</div>
      <div className="recents" data-scroll="recent">
        {recent.length ? (
          recent.map((entry) => {
            const status = !ended(entry) && labels[entry.status];
            const label = status ? `${entry.title} · ${status}` : entry.title;
            const current = page === 'workbench' && currentId === entry.id;
            return (
              <button
                type="button"
                key={conversationId(entry)}
                className={`recent${current ? ' current' : ''}`}
                data-testid="open"
                data-id={entry.id}
                title={label}
                aria-label={label}
                aria-current={current ? 'page' : undefined}
                onClick={() => void host.openConversation(entry.id).catch((error) => host.reportError(error))}
              >
                <Icon name="chat" />
                <span>{entry.title}</span>
                {status ? <i className={`status-dot ${entry.status}`} /> : null}
              </button>
            );
          })
        ) : (
          <p className="recent-empty">{tr('desktop.recentConversationsEmpty')}</p>
        )}
      </div>
      <div className="side-bottom">
        <Button
          label={tr('desktop.settings')}
          icon="settings"
          variant={page === 'settings' ? 'active' : ''}
          title={tr('desktop.settings')}
          data-testid="nav:settings"
          onClick={() => void host.navigate('settings').catch((error) => host.reportError(error))}
        />
      </div>
    </aside>
  );
}

function PhoneHeaderTitle() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const previewSerial = useWorkbenchStore((state) => state.previewSerial);
  const ids = previewPhoneIds(snapshot);
  const serial = viewedSerial(snapshot, previewSerial, ids);
  const remote = snapshot.remoteAccess?.serial === serial && snapshot.remoteAccess.mode === 'control';
  const owned =
    !!serial &&
    !snapshot.manual &&
    !!activeTask(snapshot) &&
    taskPhoneIds(activeTask(snapshot)).includes(serial);
  const status = remote
    ? tr('desktop.controlledRemotely')
    : owned
      ? tr('desktop.operating')
      : snapshot.manual
        ? tr('desktop.manualControl')
        : tr('desktop.viewOnly');
  return (
    <>
      {ids.length ? (
        <select
          id="phone-device"
          className="phone-header-device"
          aria-label={tr('desktop.phonePreview2')}
          title={serial ? deviceName(snapshot, serial) : undefined}
          value={serial || ''}
          onChange={(event) => void host.setPhoneDevice(event.target.value)}
        >
          {ids.map((id: string) => (
            <option value={id} key={id}>
              {deviceName(snapshot, id)}
            </option>
          ))}
        </select>
      ) : (
        <span className="page-title">{tr('common.phones')}</span>
      )}
      <span className="phone-ownership" role="status">
        {serial ? status : ''}
      </span>
    </>
  );
}

function ShellHeading() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const page = useUiStore((state) => state.page);
  const currentId = useWorkbenchStore((state) => state.currentId);
  if (dataRecoveryRequired(snapshot.dataRecovery?.status))
    return <span className="page-title">{tr('desktop.dataRecoveryTitle')}</span>;
  const current = currentConversationTask(snapshot.tasks, currentId);
  if (page === 'phone-control') return <PhoneHeaderTitle />;
  const heading = pageHeading(snapshot, page, current);
  const allEnded = current && conversationTurns(snapshot.tasks, current).every(ended);
  return (
    <>
      {channelPage(page) ? (
        <>
          <button
            type="button"
            className="breadcrumb-link"
            data-testid="nav:channels"
            onClick={() => void host.navigate('channels').catch((error) => host.reportError(error))}
          >
            <span>{tr('common.channels')}</span>
          </button>
          <span className="breadcrumb-divider">/</span>
        </>
      ) : null}
      {page === 'workbench' && current ? (
        <span className="title-symbol">
          <Icon name="folder" />
        </span>
      ) : null}
      <span className="page-title" title={heading}>
        {heading}
      </span>
      {page === 'workbench' && current ? (
        <details
          className="menu conversation-menu"
          data-detail={'conversation-menu-' + conversationId(current)}
          key={conversationId(current)}
        >
          <summary aria-label={tr('desktop.conversationActions')} title={tr('desktop.conversationActions')}>
            <Icon name="more" />
          </summary>
          <div className="menu-content">
            <Button
              label={tr('desktop.rename')}
              icon="edit"
              data-testid="rename"
              data-id={current.id}
              onClick={() =>
                void host.renameConversation(current.id).catch((error) => host.reportError(error))
              }
            />
            <Button
              label={current.archived ? tr('desktop.unarchiveTask') : tr('desktop.archive')}
              icon="archive"
              data-testid="archive"
              data-id={current.id}
              disabled={!allEnded}
              onClick={() =>
                void host.archiveConversation(current.id).catch((error) => host.reportError(error))
              }
            />
            <Button
              label={tr('desktop.workspaceFiles')}
              icon="folder"
              data-testid="openWorkspace"
              onClick={() => void host.openWorkspace().catch((error) => host.reportError(error))}
            />
          </div>
        </details>
      ) : null}
    </>
  );
}

function ShellIconButton({
  action,
  label,
  icon,
  disabled,
  onClick,
}: {
  action: string;
  label: string;
  icon: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return <IconButton data-testid={action} label={label} icon={icon} disabled={disabled} onClick={onClick} />;
}

function PhoneHeaderActions() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const previewSerial = useWorkbenchStore((state) => state.previewSerial);
  const previewFrame = useWorkbenchStore((state) => state.previewFrame);
  const previewPaused = useWorkbenchStore((state) => state.previewPaused);
  const previewStarting = useWorkbenchStore((state) => state.previewStarting);
  const previewError = useWorkbenchStore((state) => state.previewError);
  const previewing = useWorkbenchStore((state) => state.previewing);
  const videoState = useWorkbenchStore((state) => state.video);
  const turnControls = useWorkbenchStore((state) => state.turnControls);
  const serial = viewedSerial(snapshot, previewSerial);
  const screen = previewFrame?.serial === serial ? previewFrame : null;
  const video = videoState && videoState.serial === serial && videoState.hasPicture ? videoState : null;
  const manual = snapshot.manual && serial === snapshot.serial;
  const remote = snapshot.remoteAccess?.serial === serial && snapshot.remoteAccess.mode === 'control';
  const manualTask = activeTask(snapshot);
  const manualAvailable = serial && (!manualTask || taskPhoneIds(manualTask).includes(serial));
  const canOperate =
    manual &&
    !remote &&
    !previewPaused &&
    !previewStarting &&
    (video?.running ? video.hasPicture : screen && freshFrame(screen));
  const unavailable = canOperate ? undefined : true;
  const previewLabel = previewStarting
    ? tr('desktop.connectingScreen')
    : previewing && !previewPaused
      ? tr('desktop.pauseUpdates')
      : tr('desktop.resumeUpdates');
  const captureLabel = video?.running ? tr('desktop.reconnectLiveView') : tr('desktop.refreshScreen');
  const showPreviewActions = serial && !previewError && (!previewPaused || screen || video);
  const run = (action: () => unknown) =>
    void Promise.resolve(action()).catch((error) => host.reportError(error));
  return (
    <div className="phone-header-actions">
      {showPreviewActions ? (
        <>
          <ShellIconButton
            action="preview"
            label={previewLabel}
            icon={previewing && !previewPaused ? 'pause' : 'play'}
            disabled={previewStarting}
            onClick={() => run(() => host.phoneTogglePreview())}
          />
          <ShellIconButton
            action={video?.running ? 'restartPreview' : 'capture'}
            label={captureLabel}
            icon="refresh"
            disabled={previewStarting}
            onClick={() => run(() => (video?.running ? host.phoneRestartPreview() : host.phoneCapture()))}
          />
        </>
      ) : null}
      <ShellIconButton
        action="phone-network:open"
        label={tr('desktop.phoneNetworkSharing')}
        icon="network"
        disabled={!serial}
        onClick={() => host.openPhoneNetwork(serial || '')}
      />
      <span className="phone-header-hand">
        <ShellIconButton
          action="phoneText"
          label={tr('desktop.enterTextPhone')}
          icon="keyboard"
          disabled={unavailable}
          onClick={() => host.openPhoneText(serial)}
        />
        <ShellIconButton
          action="phoneApps"
          label={tr('desktop.openPhoneApp')}
          icon="apps"
          disabled={unavailable}
          onClick={() => host.openPhoneApps(serial)}
        />
      </span>
      <details className="phone-tools" data-detail="phone-tools">
        <summary title={tr('desktop.phoneActions')} aria-label={tr('desktop.phoneActions')}>
          <Icon name="more" />
        </summary>
        <div className="menu-content phone-tools-popover">
          <Button
            label={tr('desktop.enterTextPhone')}
            icon="keyboard"
            data-testid="phoneText"
            disabled={unavailable}
            onClick={() => host.openPhoneText(serial)}
          />
          <Button
            label={tr('desktop.openPhoneApp')}
            icon="apps"
            data-testid="phoneApps"
            disabled={unavailable}
            onClick={() => host.openPhoneApps(serial)}
          />
          <hr />
          <Button
            label={tr('desktop.viewNewWindow')}
            icon="expand"
            data-testid="scrcpy"
            disabled={!serial}
            onClick={() => run(() => host.phoneScrcpy())}
          />
          <Button
            label={tr('desktop.saveScreen')}
            icon="download"
            data-testid="saveScreen"
            disabled={!screen && !video}
            onClick={() => run(() => host.phoneSaveScreen())}
          />
          {serial && !previewError ? (
            <Button
              label={tr('desktop.refreshScreen')}
              icon="refresh"
              data-testid="capture"
              disabled={previewStarting}
              onClick={() => run(() => host.phoneCapture())}
            />
          ) : null}
          <hr />
          <Button
            label={tr('desktop.turnPhoneScreen')}
            icon="moon"
            data-testid="sleep"
            disabled={!serial}
            onClick={() => run(() => host.phoneSleep())}
          />
          <Button
            label={tr('desktop.turnScreen30')}
            icon="eye"
            data-testid="wake"
            disabled={!manual}
            onClick={() => run(() => host.phoneWake())}
          />
          <hr />
          <Button
            label={tr('desktop.phoneNetworkSharing')}
            icon="network"
            data-testid="phone-network:open"
            data-serial={serial || ''}
            disabled={!serial}
            onClick={() => host.openPhoneNetwork(serial || '')}
          />
          <hr />
          <Button
            label={tr('desktop.manage')}
            icon="settings"
            data-testid="manageDevice"
            data-serial={serial || ''}
            disabled={!serial}
            onClick={() => serial && host.manageDevice(serial)}
          />
          {manualTask ? (
            <>
              <Button
                label={tr('common.viewConversation')}
                icon="chat"
                data-testid="phoneConversation"
                data-id={manualTask.id}
                onClick={() =>
                  void host.openConversation(manualTask.id).catch((error) => host.reportError(error))
                }
              />
              <Button
                label={tr('common.stopTask')}
                icon="stop"
                variant="danger quiet"
                data-testid={manual ? 'stopManual' : 'stop'}
                data-id={manualTask.id}
                disabled={
                  manualTask.status === 'stopping' ||
                  turnControls.has(manualTask.id) ||
                  !!snapshot.hostDisconnected
                }
                onClick={() => run(() => host.stopTurn(manualTask.id, { manual }))}
              />
            </>
          ) : null}
        </div>
      </details>
      {remote ? (
        <Button
          label={tr('desktop.takeOverHere')}
          icon="hand"
          className="small"
          data-testid="takeover"
          onClick={() => run(() => host.takeover(true))}
        />
      ) : null}
      {manual ? (
        manualTask ? (
          <ContinueButton task={manualTask} className="primary small" />
        ) : (
          <Button
            label={tr('desktop.returnViewing')}
            icon="play"
            variant="primary small"
            data-testid="continue"
            onClick={() => run(() => host.continueTurn('', undefined))}
          />
        )
      ) : manualAvailable ? (
        <Button
          label={tr('desktop.controlPhoneMyself')}
          icon="hand"
          variant={previewError ? 'small' : 'primary small'}
          data-testid="takeover"
          onClick={() => run(() => host.takeover(true))}
        />
      ) : null}
    </div>
  );
}

function ShellActions() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const page = useUiStore((state) => state.page);
  const phoneOpen = useWorkbenchStore((state) => state.phoneOpen);
  const currentId = useWorkbenchStore((state) => state.currentId);
  if (page === 'onboarding' || dataRecoveryRequired(snapshot.dataRecovery?.status)) return null;
  if (page === 'phone-control') return <PhoneHeaderActions />;
  if (page === 'devices')
    return (
      <Button
        label={tr('desktop.addPhone')}
        icon="plus"
        variant="primary small"
        data-testid="connectPhone"
        onClick={() => host.connectPhone()}
      />
    );
  if (page === 'workbench') {
    const current = currentConversationTask(snapshot.tasks, currentId);
    const phoneLabel = phoneOpen ? tr('desktop.hideScreen') : tr('desktop.viewPhone');
    if (phoneOpen || onlinePhones(snapshot).length)
      return (
        <Button
          label={phoneLabel}
          icon="eye"
          variant="ghost"
          className={phoneOpen ? 'selected' : ''}
          aria-label={phoneLabel}
          title={phoneLabel}
          aria-expanded={phoneOpen}
          aria-controls="phone-pane"
          data-testid="phone"
          onClick={() => host.togglePhone()}
        />
      );
    if (current && current.status !== 'waiting_device')
      return (
        <Button
          label={tr('common.connectPhone')}
          icon="plus"
          data-testid="connectPhone"
          onClick={() => host.connectPhone()}
        />
      );
    return null;
  }
  if (host.platform === 'darwin' && page === 'settings') return <SettingsSectionPicker />;
  return null;
}

function RecoveryNotice() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  if (snapshot.hostDisconnected)
    return (
      <div className="notice error desktop-notice" role="alert">
        <p>{snapshot.service?.error || tr('desktop.restoringService')}</p>
        <Button
          label={tr('desktop.restoreService')}
          icon="refresh"
          className="small"
          data-testid="recoverHost"
          disabled={snapshot.service?.status === 'starting'}
          onClick={() => void host.recoverHost().catch((error) => host.reportError(error))}
        />
      </div>
    );
  if (snapshot.dataRecovery?.status === 'restored')
    return (
      <div className="notice warning desktop-notice" role="status">
        <p>{tr('desktop.restoredRecentReadable')}</p>
        <Button
          label={tr('desktop.openDataFolder')}
          icon="folder"
          className="small"
          data-testid="openData"
          onClick={() => void host.openDataFolder().catch((error) => host.reportError(error))}
        />
      </div>
    );
  return null;
}

function RecoveryPage({ status, preserved }: { status: string; preserved?: string }) {
  const host = useHost();
  if (status === 'newer')
    return (
      <section className="page recovery-page" data-scroll="recovery">
        <h1>{tr('desktop.localDataNewer')}</h1>
        <p>{tr('desktop.installVersionUsing')}</p>
        <Button
          label={tr('desktop.openDataFolder')}
          icon="folder"
          data-testid="openData"
          onClick={() => void host.openDataFolder().catch((error) => host.reportError(error))}
        />
      </section>
    );
  return (
    <section className="page recovery-page" data-scroll="recovery">
      <h1>{tr('desktop.localDataRead')}</h1>
      <p>{tr('desktop.damagedFilePreserved')}</p>
      {preserved ? <p className="mono">{preserved}</p> : null}
      <div className="actions wrap">
        <Button
          label={tr('desktop.restoreBackup')}
          icon="refresh"
          variant="primary"
          data-testid="restoreData"
          onClick={() => void host.restoreData().catch((error) => host.reportError(error))}
        />
        <Button
          label={tr('desktop.openDataFolder')}
          icon="folder"
          data-testid="openData"
          onClick={() => void host.openDataFolder().catch((error) => host.reportError(error))}
        />
        <Button
          label={tr('desktop.startEmptyHistory')}
          variant="danger quiet"
          data-testid="resetData"
          onClick={() => void host.resetData().catch((error) => host.reportError(error))}
        />
      </div>
    </section>
  );
}

function CurrentPage() {
  const snapshot = useHostStore((state) => state.snapshot);
  const page = useUiStore((state) => state.page);
  const recovery = snapshot.dataRecovery;
  if (dataRecoveryRequired(recovery?.status))
    return <RecoveryPage status={recovery.status} preserved={recovery.preserved} />;
  if (page.startsWith('channel:')) return <ChannelDetailPage />;
  switch (page) {
    case 'skills':
      return <SkillsPage />;
    case 'history':
      return <HistoryPage />;
    case 'activity':
      return <ActivityPage />;
    case 'app-experiences':
      return <AppExperiencesPage />;
    case 'schedules':
      return <SchedulesPage />;
    case 'devices':
      return <DevicesPage />;
    case 'phone-control':
      return <PhonePanel fullPage />;
    case 'channels':
      return <ChannelsPage />;
    case 'wechat':
      return <WechatPage />;
    case 'settings':
      return <SettingsPage />;
    case 'onboarding':
      return <OnboardingPage />;
    default:
      return <WorkbenchPage />;
  }
}

export function Shell() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const page = useUiStore((state) => state.page);
  const sidebarOpen = useUiStore((state) => state.sidebarOpen);
  const setupPage = page === 'onboarding';
  const heading = <ShellHeading />;
  const actions = <ShellActions />;
  return (
    <>
      <div
        className={`shell${sidebarOpen ? '' : ' sidebar-collapsed'}${setupPage ? ' onboarding-shell' : ''}`}
      >
        {setupPage ? null : <Sidebar />}
        <main className="main">
          {host.platform !== 'win32' ? (
            <header className="topbar">
              <div className="top-heading">
                {!sidebarOpen && !setupPage ? (
                  <IconButton
                    data-testid="sidebar"
                    label={tr('desktop.expandSidebar')}
                    icon="panel"
                    onClick={() => host.toggleSidebar()}
                  />
                ) : null}
                {heading}
              </div>
              <div className="top-actions">{actions}</div>
            </header>
          ) : null}
          <RecoveryNotice />
          <CurrentPage />
        </main>
      </div>
      <WindowChrome title={heading} actions={actions} />
    </>
  );
}
