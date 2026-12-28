import { toast } from '@sim/emcn'
import { sanitizeTimezoneForDisplay } from '@sim/utils/timezone'
import type { TimezoneState } from '@/hooks/queries/general-settings'

/**
 * Says why a Date cell can't be edited until the user's timezone is usable.
 *
 * @returns `true` when the edit is blocked (and the reason was toasted), `false` when it can go ahead.
 */
export function toastTimezoneEditBlocked(state: TimezoneState): boolean {
  if (state.status === 'ready') return false
  if (state.status === 'loading') {
    toast.error("Couldn't edit Date cells", {
      description: 'Your timezone is still loading. Try again in a moment',
    })
  } else if (state.status === 'error') {
    toast.error("Couldn't load your timezone", {
      description: 'Try again before editing Date cells',
    })
  } else {
    const savedTimezone = sanitizeTimezoneForDisplay(state.savedTimezone ?? '')
    toast.error("Couldn't edit Date cells", {
      description: `Your saved timezone “${savedTimezone}” is invalid. Update it in Settings → Preferences`,
    })
  }
  return true
}
