import { create } from 'zustand';

export type SkillSelection = { mode: 'auto' | 'none' | 'selected'; id?: string };

export const automaticSkill: SkillSelection = { mode: 'auto' };

export type PendingSend = {
  id: string;
  sessionId: string;
  turnId?: string;
  text: string;
  screen: any;
  apkId?: string;
};

export type PhoneVideoState = { serial: string; running: boolean; hasPicture: boolean } | null;

export type WorkbenchState = {
  currentId: string;
  draft: string;
  skillSelection: SkillSelection;
  attachedScreen: any;
  sending: PendingSend | null;
  failedSends: Map<string, PendingSend>;
  queuedEdits: Map<string, string>;
  queuedBusy: Set<string>;
  turnControls: Map<string, 'stop' | 'continue'>;
  composerSession: string;
  composing: boolean;
  modelChecking: boolean;
  phoneOpen: boolean;
  previewSerial: string | null;
  previewFrame: any;
  previewPaused: boolean;
  previewStarting: boolean;
  previewError: string;
  previewing: boolean;
  video: PhoneVideoState;
  latestHidden: boolean;
  setLatestHidden: (hidden: boolean) => void;
  setCurrentId: (id: string) => void;
  setDraft: (draft: string) => void;
  setSkillSelection: (selection: SkillSelection) => void;
  setAttachedScreen: (screen: any) => void;
  setSending: (message: PendingSend | null) => void;
  setComposing: (composing: boolean) => void;
  setPhoneOpen: (open: boolean) => void;
  setQueuedEdit: (id: string, text: string) => void;
  deleteQueuedEdit: (id: string) => void;
  setQueuedBusy: (id: string, busy: boolean) => void;
  setTurnControl: (id: string, action: 'stop' | 'continue' | null) => void;
  setFailedSend: (message: PendingSend | null, id?: string) => void;
};

const initialPhoneOpen = typeof localStorage !== 'undefined' && localStorage.getItem('phone') === 'true';

export const useWorkbenchStore = create<WorkbenchState>((set) => ({
  currentId: '',
  draft: '',
  skillSelection: { mode: 'auto' },
  attachedScreen: null,
  sending: null,
  failedSends: new Map(),
  queuedEdits: new Map(),
  queuedBusy: new Set(),
  turnControls: new Map(),
  composerSession: '',
  composing: false,
  modelChecking: false,
  phoneOpen: initialPhoneOpen,
  previewSerial: typeof localStorage !== 'undefined' ? localStorage.getItem('phone-control-device') : null,
  previewFrame: null,
  previewPaused: false,
  previewStarting: false,
  previewError: '',
  previewing: false,
  video: null,
  latestHidden: true,
  setLatestHidden: (latestHidden) => set({ latestHidden }),
  setCurrentId: (currentId) => set({ currentId }),
  setDraft: (draft) => set({ draft }),
  setSkillSelection: (skillSelection) => set({ skillSelection }),
  setAttachedScreen: (attachedScreen) => set({ attachedScreen }),
  setSending: (sending) => set({ sending }),
  setComposing: (composing) => set({ composing }),
  setPhoneOpen: (phoneOpen) => set({ phoneOpen }),
  setQueuedEdit: (id, text) => set((state) => ({ queuedEdits: new Map(state.queuedEdits).set(id, text) })),
  deleteQueuedEdit: (id) =>
    set((state) => {
      const queuedEdits = new Map(state.queuedEdits);
      queuedEdits.delete(id);
      return { queuedEdits };
    }),
  setQueuedBusy: (id, busy) =>
    set((state) => {
      const queuedBusy = new Set(state.queuedBusy);
      if (busy) queuedBusy.add(id);
      else queuedBusy.delete(id);
      return { queuedBusy };
    }),
  setTurnControl: (id, action) =>
    set((state) => {
      const turnControls = new Map(state.turnControls);
      if (action) turnControls.set(id, action);
      else turnControls.delete(id);
      return { turnControls };
    }),
  setFailedSend: (message, id) =>
    set((state) => {
      const failedSends = new Map(state.failedSends);
      if (message) failedSends.set(id || message.id, message);
      return { failedSends };
    }),
}));

export type ReadingPosition = { top: number; follow: boolean };

export const readingPositions = new Map<string, ReadingPosition>();

export const nearLatest = (el: HTMLElement) => el.scrollHeight - el.clientHeight - el.scrollTop < 32;

export function rememberReadingPosition(conversation: string, el: HTMLElement, follow?: boolean) {
  readingPositions.set(conversation, {
    top: el.scrollTop,
    follow: follow ?? nearLatest(el),
  });
}
