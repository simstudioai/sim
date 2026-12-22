import { contextBridge, ipcRenderer } from 'electron'
import { exposeCardWindow } from '@/preload/card-window'
import { exposeShellTheme } from '@/preload/shell-theme'
import type { PillApi, PillView } from '@/shared/meeting-pill'

const api: PillApi = {
  getView: () => ipcRenderer.invoke('pill:get-view'),
  onView: (callback) => {
    const listener = (_event: unknown, view: PillView) => callback(view)
    ipcRenderer.on('pill:view', listener)
    return () => ipcRenderer.removeListener('pill:view', listener)
  },
  send: (command) => ipcRenderer.send('pill:command', command),
  resize: (width, height) => ipcRenderer.send('pill:resize', width, height),
}

contextBridge.exposeInMainWorld('simPill', api)
exposeShellTheme()
exposeCardWindow()
