import type { SimMeetingWindowApi } from '@sim/desktop-bridge'
import { getDesktopBridge, getDesktopPlatform } from '@/lib/desktop'

/** Records meetings on this Mac. */
export type MeetingRecorder = SimMeetingWindowApi['meetings']

/** This Mac's recorder, from one of Sim's own windows or a meeting's floating one. */
export function getMeetingRecorder(): MeetingRecorder | undefined {
  if (typeof window === 'undefined') return undefined
  return window.simMeetingWindow?.meetings ?? getDesktopBridge()?.meetings
}

const MIN_MACOS = { major: 14, minor: 2 }

interface UserAgentData {
  getHighEntropyValues(hints: string[]): Promise<{ platformVersion?: string }>
}

/** Whether macOS itself is too old. Its version in `userAgent` is frozen, so it must be asked for. */
async function isMacTooOld(): Promise<boolean> {
  const { userAgentData } = navigator as Navigator & { userAgentData?: UserAgentData }
  const { platformVersion } = (await userAgentData?.getHighEntropyValues(['platformVersion'])) ?? {}
  const [major = Number.NaN, minor = 0] = (platformVersion ?? '').split('.').map(Number)
  return major < MIN_MACOS.major || (major === MIN_MACOS.major && minor < MIN_MACOS.minor)
}

/** Why this page cannot record a meeting, when it has no recorder. */
export async function explainNoRecorder(): Promise<
  'browser' | 'not_a_mac' | 'old_macos' | 'old_app'
> {
  if (!getDesktopBridge()) return 'browser'
  if (getDesktopPlatform() !== 'darwin') return 'not_a_mac'
  return (await isMacTooOld().catch(() => false)) ? 'old_macos' : 'old_app'
}
