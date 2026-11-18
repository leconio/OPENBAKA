import { createContext, useContext, type ReactNode } from 'react';

export type HostApi = {
  platform: string;
  invoke: <T = any>(method: string, args?: any) => Promise<T>;
  refresh: () => Promise<any>;
  installUpdate: () => Promise<void>;
  navigate: (page: string, section?: string, taskId?: string) => Promise<boolean>;
  newConversation: () => Promise<void>;
  openConversation: (id: string) => Promise<boolean>;
  renameConversation: (id: string) => Promise<void>;
  archiveConversation: (id: string) => Promise<void>;
  openWorkspace: () => Promise<void>;
  toggleSidebar: () => void;
  navigateHistory: (delta: number) => Promise<void>;
  connectPhone: (initial?: 'usb' | 'wireless') => void;
  recoverHost: () => Promise<any>;
  openDataFolder: () => Promise<void>;
  ensureDataSharing: (review?: boolean) => Promise<boolean>;
  openPrivacyPolicy: () => void;
  openReportAI: () => void;
  restoreData: () => Promise<any>;
  resetData: () => Promise<any>;
  openActivityTask: (id: string) => Promise<boolean>;
  stopActivityTask: (id: string) => Promise<void>;
  continueActivityTask: (id: string, interventionId: string) => Promise<void>;
  toast: (message: string) => void;
  confirm: (title: string, message: string, label?: string, danger?: boolean) => Promise<boolean | string>;
  thumbnail: (serial: string) => string;
  agentOwned: (serial: string) => boolean;
  openModel: (options?: any) => void;
  openConnection: (initial?: 'usb' | 'wireless') => void;
  inspectDevice: (serial: string) => Promise<boolean> | boolean;
  manageDevice: (serial: string) => void;
  selectSkill: (selection: any, newTask: boolean) => Promise<void>;
  openHistory: (source?: string) => Promise<boolean> | boolean;
  openModelEditor: (id?: string) => void;
  startOnboarding: () => Promise<void>;
  reload: () => void;
  registerSettingsSave: (
    section: 'network' | 'diagnostics' | 'models',
    save: (() => Promise<void>) | null,
  ) => void;
  consumeDraft: (text: string) => void;
  updateDraft: (text: string) => void;
  beginDraftComposition: (element: HTMLElement) => void;
  endDraftComposition: (text: string) => void;
  setQueuedEdit: (id: string, text: string) => void;
  resetWorkbench: () => void;
  reportError: (error: unknown, area?: string) => void;
  togglePhone: () => void;
  showPhone: () => Promise<void> | void;
  sendMessage: (options?: {
    alternate?: boolean;
    selection?: [number, number, 'forward' | 'backward' | 'none' | null];
  }) => Promise<void>;
  stopTurn: (id: string, options?: { manual?: boolean }) => Promise<void>;
  continueTurn: (id: string, interventionId?: string) => Promise<void>;
  confirmTask: (id: string, allow: boolean, confirmationId?: string) => Promise<void>;
  takeover: (standalone?: boolean) => Promise<void>;
  retryTask: (id: string) => Promise<void>;
  copyResult: (id: string) => Promise<void>;
  openExport: (id: string) => void;
  openDelivery: (id: string) => void;
  openAttachment: (taskId: string, attachmentId: string) => void;
  chooseApk: () => Promise<void>;
  removeApk: () => Promise<void>;
  attachScreen: () => Promise<void>;
  removeAttachment: () => Promise<void>;
  previewAttachment: () => void;
  viewContext: (taskId: string, updateId?: string) => void;
  openScreenshot: (taskId: string, index: number) => void;
  reviewAppPermission: (taskId: string, permission: string) => Promise<void>;
  useExample: (prompt: string) => Promise<void>;
  checkReadyModel: () => Promise<void>;
  queuedAction: (action: string, id: string) => Promise<void>;
  copyFailed: (id: string) => Promise<void>;
  removeFailed: (id: string) => void;
  resendHelpLink: (id: string, interventionId?: string) => Promise<void>;
  setPhoneDevice: (serial: string) => Promise<void>;
  phoneTogglePreview: () => Promise<void>;
  phoneCapture: () => Promise<void>;
  phoneRestartPreview: () => Promise<void>;
  phoneSaveScreen: () => Promise<void>;
  phoneSleep: () => Promise<void>;
  phoneWake: () => Promise<void>;
  phoneScrcpy: () => Promise<void>;
  phoneManualButton: (button: string) => Promise<void>;
  openPhoneText: (serial?: string | null) => void;
  submitPhoneText: (serial: string | null | undefined, text: string) => Promise<void>;
  openPhoneApps: (serial?: string | null) => void;
  launchPhoneApp: (serial: string | null | undefined, packageName: string) => Promise<void>;
  openPhoneNetwork: (serial: string) => void;
  phoneMediaMounted: (media: { image?: HTMLImageElement | null; surface?: HTMLElement | null }) => void;
  phonePointerDown: (event: PointerEvent) => void;
};

const HostContext = createContext<HostApi | null>(null);

export function HostProvider({ host, children }: { host: HostApi; children: ReactNode }) {
  return <HostContext.Provider value={host}>{children}</HostContext.Provider>;
}

export function useHost() {
  const host = useContext(HostContext);
  if (!host) throw new Error('useHost must be used inside HostProvider');
  return host;
}
