import { createStore, type StoreApi } from 'zustand/vanilla';
import { t as tr } from '../../packages/i18n/src/share.mjs';

export type JoinState = {
  visible: boolean;
  title: string;
  intro: string;
  introHidden: boolean;
  buttonVisible: boolean;
  buttonDisabled: boolean;
};

export type ConnectionState = {
  message: string;
  error: boolean;
};

export type OwnershipState = {
  hidden: boolean;
  status: string;
  takeControlHidden: boolean;
  takeControlDisabled: boolean;
  takeControlLabel: string;
  continueHidden: boolean;
  continueDisabled: boolean;
};

export type VideoState = {
  placeholderHidden: boolean;
  playVisible: boolean;
  reconnectVisible: boolean;
};

export type UnlockState = {
  open: boolean;
  toggleHidden: boolean;
  toggleDisabled: boolean;
  inputDisabled: boolean;
  submitDisabled: boolean;
  cancelDisabled: boolean;
  submitLabel: string;
  hint: string;
  feedback: string;
  feedbackError: boolean;
};

export type StageState = {
  ratio: string;
  width: string;
  keyboardRoom: string;
};

export type DiagnosticEntry = [key: string, value: string];

export type AppState = {
  locale: string;
  join: JoinState;
  viewerVisible: boolean;
  deviceName: string;
  connection: ConnectionState;
  expiry: string;
  ownership: OwnershipState;
  video: VideoState;
  controlsHidden: boolean;
  toolbarHidden: boolean;
  textToggleHidden: boolean;
  textFormVisible: boolean;
  textValue: string;
  unlock: UnlockState;
  unlockPassword: string;
  fullscreenActive: boolean;
  inlineFullscreen: boolean;
  menuOpen: boolean;
  detailsOpen: boolean;
  diagnostics: DiagnosticEntry[];
  networkHelp: { hidden: boolean; text: string };
  stage: StageState;
  patch: (value: Partial<AppState>) => void;
  setTextValue: (value: string) => void;
  setUnlockPassword: (value: string) => void;
  setLocale: (locale: string) => void;
};

export type AppStore = StoreApi<AppState>;

export function createAppStore(locale: string): AppStore {
  return createStore<AppState>()((set) => ({
    locale,
    join: {
      visible: true,
      title: tr('share.join.connectingPhone'),
      intro: '',
      introHidden: true,
      buttonVisible: false,
      buttonDisabled: false,
    },
    viewerVisible: false,
    deviceName: tr('share.device.androidPhone'),
    connection: { message: tr('share.status.connecting'), error: false },
    expiry: '',
    ownership: {
      hidden: true,
      status: tr('share.control.viewOnly'),
      takeControlHidden: false,
      takeControlDisabled: true,
      takeControlLabel: tr('share.viewer.takeControl'),
      continueHidden: true,
      continueDisabled: true,
    },
    video: { placeholderHidden: false, playVisible: false, reconnectVisible: false },
    controlsHidden: true,
    toolbarHidden: true,
    textToggleHidden: true,
    textFormVisible: false,
    textValue: '',
    unlock: {
      open: false,
      toggleHidden: true,
      toggleDisabled: false,
      inputDisabled: false,
      submitDisabled: false,
      cancelDisabled: false,
      submitLabel: tr('share.unlock.submitWake'),
      hint: tr('share.unlock.hint'),
      feedback: '',
      feedbackError: false,
    },
    unlockPassword: '',
    fullscreenActive: false,
    inlineFullscreen: false,
    menuOpen: false,
    detailsOpen: false,
    diagnostics: [],
    networkHelp: { hidden: true, text: '' },
    stage: { ratio: '', width: '', keyboardRoom: '' },
    patch: (value) => set(value),
    setTextValue: (value) => set({ textValue: value }),
    setUnlockPassword: (value) => set({ unlockPassword: value }),
    setLocale: (value) => set({ locale: value }),
  }));
}
