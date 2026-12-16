import type { SimMeetingWindowApi } from '@sim/desktop-bridge'
import { contextBridge, ipcRenderer } from 'electron'
import { meetingsBridge } from '@/preload/meetings'

const { meetings } = meetingsBridge

if (meetings) {
  const api: SimMeetingWindowApi = {
    meetings,
    minimize: () => ipcRenderer.send('meeting-window:minimize'),
    isDocked: () => ipcRenderer.invoke('meeting-window:is-docked'),
    setDocked: (docked) => ipcRenderer.send('meeting-window:set-docked', docked),
    answerArrived: () => ipcRenderer.send('meeting-window:answer-arrived'),
    openMeeting: () => ipcRenderer.send('meeting-window:open-page'),
  }
  contextBridge.exposeInMainWorld('simMeetingWindow', api)
}
