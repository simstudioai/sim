import { omit } from '@sim/utils/object'
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'
import { registerUserDataReset } from '@/stores/user-data-reset-registry'

/** The legacy organization Home's key, so a choice made there still holds. */
const STORAGE_KEY = 'organization-home:v1'

/** Every widget a Customize Home menu has offered; storage may still hold a retired one. */
type OrganizationHomeWidget = 'Activity' | 'Workspaces' | 'Email' | 'Calendar'

interface OrganizationHomeState {
  /** What each viewer hid from Customize Home, keyed by user and organization. */
  hiddenWidgets: Record<string, OrganizationHomeWidget[]>
  setWidgetHidden: (viewer: string, widget: OrganizationHomeWidget, hidden: boolean) => void
  /** The calendar each viewer picked per account, by its credential; an absent one reads its primary. */
  calendars: Record<string, Record<string, string>>
  /** `null` returns the account to its primary calendar. */
  setCalendar: (viewer: string, credentialId: string, calendarId: string | null) => void
  reset: () => void
}

export const useOrganizationHomeStore = create<OrganizationHomeState>()(
  devtools(
    persist(
      (set) => ({
        hiddenWidgets: {},
        setWidgetHidden: (viewer, widget, hidden) =>
          set((state) => {
            const others = (state.hiddenWidgets[viewer] ?? []).filter((item) => item !== widget)
            return {
              hiddenWidgets: {
                ...state.hiddenWidgets,
                [viewer]: hidden ? [...others, widget] : others,
              },
            }
          }),
        calendars: {},
        setCalendar: (viewer, credentialId, calendarId) =>
          set((state) => {
            const others = omit(state.calendars[viewer] ?? {}, [credentialId])
            return {
              calendars: {
                ...state.calendars,
                [viewer]: calendarId === null ? others : { ...others, [credentialId]: calendarId },
              },
            }
          }),
        reset: () => set({ hiddenWidgets: {}, calendars: {} }),
      }),
      {
        name: STORAGE_KEY,
        partialize: (state) => ({ hiddenWidgets: state.hiddenWidgets, calendars: state.calendars }),
      }
    ),
    { name: 'organization-home-store' }
  )
)

registerUserDataReset(STORAGE_KEY, () => {
  useOrganizationHomeStore.getState().reset()
  void useOrganizationHomeStore.persist.clearStorage()
})
