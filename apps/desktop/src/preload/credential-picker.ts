import { contextBridge, ipcRenderer } from 'electron'
import { exposeShellTheme } from '@/preload/shell-theme'
import type { CredentialPickerApi } from '@/shared/browser-credentials'

const api: CredentialPickerApi = {
  configuration: () => ipcRenderer.invoke('credential-picker:configuration'),
  onConfiguration: (callback) => {
    ipcRenderer.on('credential-picker:configuration-changed', (_event, configuration) =>
      callback(configuration)
    )
  },
  onNavigate: (callback) => {
    ipcRenderer.on('credential-picker:navigate', (_event, step) => callback(step === -1 ? -1 : 1))
  },
  highlight: (id) => ipcRenderer.send('credential-picker:highlight', id),
  select: (id) => ipcRenderer.invoke('credential-picker:select', id),
  respond: (response) => ipcRenderer.invoke('credential-picker:respond', response),
  manage: () => ipcRenderer.send('credential-picker:manage'),
  dismiss: () => ipcRenderer.send('credential-picker:dismiss'),
  resize: (height) => ipcRenderer.send('credential-picker:resize', height),
}

contextBridge.exposeInMainWorld('simCredentialPicker', api)
exposeShellTheme()
