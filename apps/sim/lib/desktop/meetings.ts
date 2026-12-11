import type { SimMeetingWindowApi } from '@sim/desktop-bridge'
import { getDesktopBridge, getDesktopPlatform } from '@/lib/desktop'

/** Records meetings on this Mac. */
export type MeetingRecorder = SimMeetingWindowApi['meetings']

/** This Mac's recorder, from one of Sim's own windows or a meeting's floating one. */
export function getMeetingRecorder(): MeetingRecorder | undefined {
  if (typeof window === 'undefined') return undefined
  return window.simMeetingWindow?.meetings ?? getDesktopBridge()?.meetings
}

/** Why this page cannot record a meeting, when it has no recorder. */
export function explainNoRecorder(): 'browser' | 'not_a_mac' | 'old_macos' | 'old_app' {
  const bridge = getDesktopBridge()
  if (!bridge) return 'browser'
  if (getDesktopPlatform() !== 'darwin') return 'not_a_mac'
  return bridge.meetingsNeedNewerMacos ? 'old_macos' : 'old_app'
}
