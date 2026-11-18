import { create } from 'zustand';

const pageSize = 20;
type ActivityFilter = 'all' | 'active' | 'ended';
type ActivityAction = 'stop' | 'continue';

type ActivityState = {
  filter: ActivityFilter;
  limit: number;
  readingTop: number;
  busy: Record<string, ActivityAction>;
  setFilter: (filter: ActivityFilter) => void;
  showMore: () => void;
  setReadingTop: (top: number) => void;
  setBusy: (id: string, action: ActivityAction | null) => void;
};

export const useActivityStore = create<ActivityState>((set) => ({
  filter: 'all',
  limit: pageSize,
  readingTop: 0,
  busy: {},
  setFilter: (filter) => set({ filter, limit: pageSize }),
  showMore: () => set((state) => ({ limit: state.limit + pageSize })),
  setReadingTop: (readingTop) => set({ readingTop }),
  setBusy: (id, action) =>
    set((state) => {
      const busy = { ...state.busy };
      if (action) busy[id] = action;
      else delete busy[id];
      return { busy };
    }),
}));
