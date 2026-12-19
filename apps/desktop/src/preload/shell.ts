import { contextBridge, ipcRenderer } from 'electron'
import { exposeCardWindow } from '@/preload/card-window'
import { exposeShellTheme } from '@/preload/shell-theme'
import type { ShellWindowApi } from '@/shared/shell'

const api: ShellWindowApi = {
  resizeContent: (height) => ipcRenderer.send('shell:resize', height),
  getDialogConfiguration: () => ipcRenderer.invoke('shell:configuration'),
  respond: (response, checked) => ipcRenderer.send('shell:respond', response, checked),
  server: {
    getConfiguration: () => ipcRenderer.invoke('server:get-configuration'),
    setOrigin: (origin) => ipcRenderer.invoke('server:set-origin', origin),
  },
}

contextBridge.exposeInMainWorld('simShell', api)
exposeShellTheme()
exposeCardWindow()
