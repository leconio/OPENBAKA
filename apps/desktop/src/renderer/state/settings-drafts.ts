import { create } from 'zustand';

type DraftKey = 'network' | 'diagnostics' | 'decision' | `channel:${string}`;
const useDrafts = create<Partial<Record<DraftKey, unknown>>>(() => ({}));

// Unsubmitted credentials stay in the renderer for this app session.
export function useSettingsDraft<T>(key: DraftKey) {
  const draft = useDrafts((state) => state[key]) as T | undefined;
  const setDraft = (value?: T) => useDrafts.setState({ [key]: value });
  const clearSavedDraft = (saved: T) => {
    if (useDrafts.getState()[key] === saved) setDraft();
  };
  return { draft, setDraft, clearSavedDraft };
}
