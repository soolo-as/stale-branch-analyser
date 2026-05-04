const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  listProjects: () => ipcRenderer.invoke('list-projects'),
  addProject: (p) => ipcRenderer.invoke('add-project', p),
  removeProject: (p) => ipcRenderer.invoke('remove-project', p),
  analyze: (p) => ipcRenderer.invoke('analyze', p),
  cancelAnalysis: () => ipcRenderer.invoke('cancel-analysis'),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  saveSettings: (s) => ipcRenderer.invoke('save-settings', s),
  defaultSettings: () => ipcRenderer.invoke('default-settings'),
  getProjectSettings: (p) => ipcRenderer.invoke('get-project-settings', p),
  saveProjectSettings: (p, override) => ipcRenderer.invoke('save-project-settings', p, override),
  exportPdf: (result) => ipcRenderer.invoke('export-pdf', result),
  onProgress: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('analyze-progress', listener);
    return () => ipcRenderer.removeListener('analyze-progress', listener);
  },
});
