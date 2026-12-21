import type {
  DesktopMeetingActionResult,
  DesktopMeetingMicrophones,
  DesktopMeetingPolicy,
  DesktopMeetingRecording,
  DesktopMeetingStart,
  DesktopMeetingTrack,
  DesktopMeetingTranscriptEvent,
  SimDesktopApi,
} from '@sim/desktop-bridge'
import { ipcRenderer } from 'electron'
import { desktopFeatures } from '@/shared/platform-features'

const features = desktopFeatures(process.platform)

/** Recording meetings, where this Mac can: for Sim's full windows and a meeting's own. */
export const meetingsBridge: Pick<SimDesktopApi, 'meetings' | 'meetingsNeedNewerMacos'> = {
  ...(features.meetings
    ? {
        meetings: {
          getPolicy: (organizationId: string): Promise<DesktopMeetingPolicy> =>
            ipcRenderer.invoke('meetings:get-policy', organizationId),
          getRecording: (): Promise<DesktopMeetingRecording | null> =>
            ipcRenderer.invoke('meetings:get-recording'),
          flush: (): Promise<void> => ipcRenderer.invoke('meetings:flush'),
          openWindow: (): Promise<void> => ipcRenderer.invoke('meetings:open-window'),
          start: (input: DesktopMeetingStart): Promise<DesktopMeetingActionResult> =>
            ipcRenderer.invoke('meetings:start', input),
          pause: (): Promise<void> => ipcRenderer.invoke('meetings:pause'),
          resume: (): Promise<DesktopMeetingActionResult> => ipcRenderer.invoke('meetings:resume'),
          stop: (): Promise<void> => ipcRenderer.invoke('meetings:stop'),
          keepRecording: (): Promise<void> => ipcRenderer.invoke('meetings:keep-recording'),
          retryTrack: (track: DesktopMeetingTrack): Promise<void> =>
            ipcRenderer.invoke('meetings:retry-track', track),
          openCallAudioSettings: (): Promise<boolean> =>
            ipcRenderer.invoke('meetings:open-call-audio-settings'),
          openMicrophoneSettings: (): Promise<boolean> =>
            ipcRenderer.invoke('meetings:open-microphone-settings'),
          getMicrophones: (): Promise<DesktopMeetingMicrophones> =>
            ipcRenderer.invoke('meetings:get-microphones'),
          chooseMicrophone: (deviceId: string | null): Promise<void> =>
            ipcRenderer.invoke('meetings:choose-microphone', deviceId),
          onMicrophones: (callback: (microphones: DesktopMeetingMicrophones) => void) => {
            const listener = (_event: unknown, microphones: DesktopMeetingMicrophones) =>
              callback(microphones)
            ipcRenderer.on('meetings:microphones', listener)
            return () => ipcRenderer.removeListener('meetings:microphones', listener)
          },
          onRecording: (callback: (recording: DesktopMeetingRecording | null) => void) => {
            const listener = (_event: unknown, recording: DesktopMeetingRecording | null) =>
              callback(recording)
            ipcRenderer.on('meetings:recording', listener)
            return () => ipcRenderer.removeListener('meetings:recording', listener)
          },
          onTranscript: (callback: (event: DesktopMeetingTranscriptEvent) => void) => {
            const listener = (_event: unknown, event: DesktopMeetingTranscriptEvent) =>
              callback(event)
            ipcRenderer.on('meetings:transcript', listener)
            return () => ipcRenderer.removeListener('meetings:transcript', listener)
          },
        },
      }
    : process.platform === 'darwin'
      ? { meetingsNeedNewerMacos: true as const }
      : {}),
}
