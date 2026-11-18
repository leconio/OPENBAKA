import { create } from 'zustand';

export type ConnectionGuideRequest = {
  initial: 'usb' | 'wireless';
  onboarding?: boolean;
  serial?: string;
};

export type DialogState =
  | {
      type: 'contextImage';
      screen: any;
      variant: 'attachment' | 'context';
      taskId?: string;
      updateId?: string;
    }
  | { type: 'export'; taskId: string }
  | { type: 'delivery'; taskId: string }
  | { type: 'attachment'; taskId: string; attachmentId: string }
  | { type: 'image'; taskId: string; index: number }
  | { type: 'phoneApps'; serial: string }
  | { type: 'phoneText'; serial: string | null }
  | { type: 'targets'; taskId: string }
  | { type: 'taskDevices' }
  | { type: 'phoneNetwork'; serial: string };

export type UiState = {
  page: string;
  section: string;
  historyQuery: string;
  historySource: string;
  historyArchived: boolean;
  historyPage: number;
  logQuery: string;
  logComponent: string;
  logPaused: boolean;
  diagnostic: any;
  scheduleRunFocus: string | null;
  sidebarOpen: boolean;
  viewBack: boolean;
  viewForward: boolean;
  startupError: string;
  galleryVersion: number;
  scheduleDraft: { draft: any; original?: string } | null;
  skillPicker: boolean;
  modelEditor: { id?: string; guided?: boolean; onSaved?: (snapshot: any) => void } | null;
  deviceDetails: { serial: string } | null;
  connectionGuide: ConnectionGuideRequest | null;
  dialog: DialogState | null;
  confirm: {
    title: string;
    message: string;
    label?: string;
    danger?: boolean;
    resolve: (value: boolean) => void;
  } | null;
  prompt: {
    title: string;
    label: string;
    value: string;
    max: number;
    resolve: (value: string | null) => void;
  } | null;
  dataSharingConsent: {
    token: string;
    services: Array<{ role: 'main' | 'decision'; endpoint: string; model: string; api?: string }>;
    resolve: (value: boolean) => void;
  } | null;
  privacyPolicyOpen: boolean;
  reportAIOpen: boolean;
  setUi: (patch: Partial<UiState>) => void;
  askConfirm: (title: string, message: string, label?: string, danger?: boolean) => Promise<boolean>;
  askPrompt: (title: string, label: string, value: string, max: number) => Promise<string | null>;
  askDataSharing: (
    services: Array<{ role: 'main' | 'decision'; endpoint: string; model: string; api?: string }>,
    token: string,
  ) => Promise<boolean>;
};

export const useUiStore = create<UiState>((set) => ({
  page: 'workbench',
  section: 'general',
  historyQuery: '',
  historySource: '',
  historyArchived: false,
  historyPage: 0,
  logQuery: '',
  logComponent: '',
  logPaused: false,
  diagnostic: null,
  scheduleRunFocus: null,
  sidebarOpen: true,
  viewBack: false,
  viewForward: false,
  startupError: '',
  galleryVersion: 0,
  scheduleDraft: null,
  skillPicker: false,
  modelEditor: null,
  deviceDetails: null,
  connectionGuide: null,
  dialog: null,
  confirm: null,
  prompt: null,
  dataSharingConsent: null,
  privacyPolicyOpen: false,
  reportAIOpen: false,
  setUi: (patch) => set(patch),
  askConfirm: (title, message, label, danger) =>
    new Promise((resolve) => set({ confirm: { title, message, label, danger, resolve } })),
  askPrompt: (title, label, value, max) =>
    new Promise((resolve) => set({ prompt: { title, label, value, max, resolve } })),
  askDataSharing: (services, token) =>
    new Promise((resolve) => set({ dataSharingConsent: { services, token, resolve } })),
}));
