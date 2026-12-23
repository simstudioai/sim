import { sanitizeTimezoneForDisplay } from '@sim/utils/timezone'
import type { TimezoneState } from '@/hooks/queries/general-settings'

export function getTimezoneEditBlockedMessage(state: TimezoneState): string | null {
  if (state.status === 'ready') return null
  if (state.status === 'loading') {
    return 'Your timezone is still loading. Try again in a moment.'
  }
  if (state.status === 'error') {
    return "Couldn't load your timezone. Try again before editing Date cells."
  }
  const savedTimezone = sanitizeTimezoneForDisplay(state.savedTimezone ?? '')
  return `Your saved timezone “${savedTimezone}” is invalid. Update it in Settings → Preferences before editing Date cells.`
}
