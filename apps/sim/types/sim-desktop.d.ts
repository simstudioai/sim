import type { SimDesktopApi, SimMeetingWindowApi } from '@sim/desktop-bridge'

declare global {
  interface Window {
    simDesktop?: SimDesktopApi
    /** Present only in a meeting's floating window, which has no `simDesktop`. */
    simMeetingWindow?: SimMeetingWindowApi
  }
}
