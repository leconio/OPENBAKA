import { create } from 'zustand';

type AppUpdate = {
  status:
    | 'manual'
    | 'store'
    | 'idle'
    | 'checking'
    | 'current'
    | 'downloading'
    | 'ready'
    | 'installing'
    | 'error';
  version?: string;
  progress?: number;
};

type HostStore = {
  snapshot: any;
  appUpdate: AppUpdate | null;
  setSnapshot: (snapshot: any) => void;
};

export const useHostStore = create<HostStore>((set) => ({
  snapshot: null,
  appUpdate: null,
  setSnapshot: (snapshot) => set({ snapshot }),
}));

let bound = false;

export function bindHost(api: any) {
  if (bound) return;
  bound = true;
  api.onState?.((snapshot: any) => useHostStore.getState().setSnapshot(snapshot));
  Promise.resolve(api.state?.())
    .then((snapshot) => {
      if (snapshot) useHostStore.getState().setSnapshot(snapshot);
    })
    .catch(() => {});
  if (api.onAppUpdate) {
    let receivedUpdate = false;
    api.onAppUpdate((appUpdate: AppUpdate) => {
      receivedUpdate = true;
      useHostStore.setState({ appUpdate });
    });
    Promise.resolve(api.invoke('app.updateState'))
      .then((appUpdate: AppUpdate) => {
        if (!receivedUpdate) useHostStore.setState({ appUpdate });
      })
      .catch(() => {});
  }
}
