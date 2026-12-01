const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  loadState: () => ipcRenderer.invoke('state:load'),
  saveState: (json) => ipcRenderer.invoke('state:save', json),
  isEncrypted: () => ipcRenderer.invoke('state:encrypted'),
  notify: (n) => ipcRenderer.invoke('notify', n),
  exportData: (json) => ipcRenderer.invoke('file:export', json),
  importData: () => ipcRenderer.invoke('file:import'),
  ai: {
    status: () => ipcRenderer.invoke('ai:status'),
    setKey: (k) => ipcRenderer.invoke('ai:setKey', k),
    ping: () => ipcRenderer.invoke('ai:ping'),
    readjust: (a) => ipcRenderer.invoke('ai:readjust', a),
  },
  gemini: {
    status: () => ipcRenderer.invoke('gemini:status'),
    setKey: (k) => ipcRenderer.invoke('gemini:setKey', k),
    ping: (a) => ipcRenderer.invoke('gemini:ping', a),
    extractKit: (a) => ipcRenderer.invoke('gemini:extractKit', a),
    extractText: (a) => ipcRenderer.invoke('gemini:extractText', a),
  },
  kit: {
    login: (where) => ipcRenderer.invoke('kit:login', where),
    fetch: (a) => ipcRenderer.invoke('kit:fetch', a),
    defaultChecklist: () => ipcRenderer.invoke('kit:defaultChecklist'),
    pickChecklist: () => ipcRenderer.invoke('kit:pickChecklist'),
    findDocs: () => ipcRenderer.invoke('kit:findDocs'),
    pickDocs: () => ipcRenderer.invoke('kit:pickDocs'),
    readChecklist: (p) => ipcRenderer.invoke('kit:readChecklist', p),
    watchChecklist: (p) => ipcRenderer.invoke('kit:watchChecklist', p),
    onChecklistChanged: (fn) => ipcRenderer.on('kit:checklistChanged', () => fn()),
  },
  onMenu: (fn) => ipcRenderer.on('menu', (_e, cmd) => fn(cmd)),
});
