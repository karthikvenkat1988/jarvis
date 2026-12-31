// The only bridge between the HUD page and the rest of the app: a fixed list of actions.
const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel) => (cb) => {
  const fn = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, fn);
  return () => ipcRenderer.removeListener(channel, fn);
};

contextBridge.exposeInMainWorld('jarvis', {
  ask: (input) => ipcRenderer.invoke('ask', input), // { text } or { image }
  cancel: () => ipcRenderer.invoke('cancel'),
  transcribe: (audio) => ipcRenderer.invoke('transcribe', audio), // Float32Array, 16 kHz mono
  info: () => ipcRenderer.invoke('info'),
  notes: {
    list: () => ipcRenderer.invoke('notes:list'),
    archive: (id) => ipcRenderer.invoke('notes:archive', id),
    remove: (id) => ipcRenderer.invoke('notes:delete', id),
  },
  handwriting: {
    words: () => ipcRenderer.invoke('handwriting:words'),
    add: (image, text) => ipcRenderer.invoke('handwriting:add', image, text),
  },
  setMouseCapture: (on) => ipcRenderer.send('mouse-capture', !!on),
  openSettings: () => ipcRenderer.send('open-settings'),
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (s) => ipcRenderer.invoke('settings:set', s),
  },
  on: {
    notesChanged: listen('notes-changed'),
    reminder: listen('reminder'),
    asrStatus: listen('asr-status'),
    pushToTalk: listen('ptt'),
    hudHidden: listen('hud-hidden'),
    settingsChanged: listen('settings-changed'),
    train: listen('train'),
  },
});
