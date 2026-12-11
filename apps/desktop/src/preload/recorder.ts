import { contextBridge, ipcRenderer } from 'electron'
import type { CapturePageApi } from '@/shared/meeting-capture'

const api: CapturePageApi = {
  openSpeechSession: (track) => ipcRenderer.invoke('recorder:speech-session', track),
  send: (event) => ipcRenderer.send('recorder:event', event),
}

contextBridge.exposeInMainWorld('simRecorder', api)
