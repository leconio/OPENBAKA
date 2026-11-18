const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('kaka', {
  platform: process.platform,
  state: () => ipcRenderer.invoke('state'),
  invoke: (method, args = {}) => ipcRenderer.invoke('command', method, args),
  onMirror: (callback) => {
    const listener = (_, value) => callback(value);
    ipcRenderer.on('mirror', listener);
    return () => ipcRenderer.removeListener('mirror', listener);
  },
  onPhoneFrame: (decode) => {
    ipcRenderer.on('phone-frame', async (_, { id, frame }) => {
      try {
        const bytes = await decode(frame);
        ipcRenderer.send('phone-frame-result', id, bytes);
      } catch {
        ipcRenderer.send('phone-frame-result', id, null);
      }
    });
  },
  onState: (callback) => {
    const listener = (_, value) => callback(value);
    ipcRenderer.on('state', listener);
    return () => ipcRenderer.removeListener('state', listener);
  },
  onAppUpdate: (callback) => {
    const listener = (_, value) => callback(value);
    ipcRenderer.on('app-update', listener);
    return () => ipcRenderer.removeListener('app-update', listener);
  },
  onAction: (callback) => {
    const listener = (_, value) => callback(value);
    ipcRenderer.on('action', listener);
    return () => ipcRenderer.removeListener('action', listener);
  },
});
