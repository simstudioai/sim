const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('captureTest', {
  mode: () => ipcRenderer.invoke('mode'),
  setMethod: (method) => ipcRenderer.invoke('method', method),
  permissions: () => ipcRenderer.invoke('permissions'),
  power: () => ipcRenderer.invoke('power'),
  speak: (on) => ipcRenderer.invoke('speech', on),
  report: (step) => ipcRenderer.invoke('step', step),
  done: () => ipcRenderer.invoke('done'),
})
