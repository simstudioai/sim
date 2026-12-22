'use client'

import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'
import { registerUserDataReset } from '@/stores/user-data-reset-registry'

const STORAGE_KEY = 'organization-home:v1'

/** Every widget Customize Home can hide; storage may also hold one a later version adds. */
export type OrganizationHomeWidget = 'Activity' | 'Email' | 'Calendar'

interface OrganizationHomeState {
  /** What each viewer hid with Customize Home, keyed by `${userId}:${organizationId}`. */
  hiddenWidgets: Record<string, string[]>
  setWidgetHidden: (viewer: string, widget: OrganizationHomeWidget, hidden: boolean) => void
  /**
   * The calendar Home shows for each of a viewer's calendar accounts, by credential, keyed like
   * `hiddenWidgets`. An account left out shows its primary calendar.
   */
  calendarPicks: Record<string, Record<string, string>>
  /** Picks `calendarId` for an account, or clears the pick when it is the account's primary. */
  setCalendarPick: (viewer: string, credentialId: string, calendarId: string | null) => void
  reset: () => void
}

/** The viewer's Customize Home choices, kept in this browser and cleared on sign-out. */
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
        calendarPicks: {},
        setCalendarPick: (viewer, credentialId, calendarId) =>
          set((state) => {
            const others = Object.fromEntries(
              Object.entries(state.calendarPicks[viewer] ?? {}).filter(
                ([id]) => id !== credentialId
              )
            )
            return {
              calendarPicks: {
                ...state.calendarPicks,
                [viewer]: calendarId === null ? others : { ...others, [credentialId]: calendarId },
              },
            }
          }),
        reset: () => set({ hiddenWidgets: {}, calendarPicks: {} }),
      }),
      {
        name: STORAGE_KEY,
        partialize: (state) => ({
          hiddenWidgets: state.hiddenWidgets,
          calendarPicks: state.calendarPicks,
        }),
      }
    ),
    { name: 'organization-home-store' }
  )
)

registerUserDataReset(STORAGE_KEY, () => {
  useOrganizationHomeStore.getState().reset()
  void useOrganizationHomeStore.persist.clearStorage()
})
