'use client'

import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'
import { registerUserDataReset } from '@/stores/user-data-reset-registry'

const STORAGE_KEY = 'organization-home:v1'

/** Every widget Customize Home can hide; storage may also hold one a later version adds. */
export type OrganizationHomeWidget = 'Activity'

interface OrganizationHomeState {
  /** What each viewer hid with Customize Home, keyed by `${userId}:${organizationId}`. */
  hiddenWidgets: Record<string, string[]>
  setWidgetHidden: (viewer: string, widget: OrganizationHomeWidget, hidden: boolean) => void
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
        reset: () => set({ hiddenWidgets: {} }),
      }),
      {
        name: STORAGE_KEY,
        partialize: (state) => ({ hiddenWidgets: state.hiddenWidgets }),
      }
    ),
    { name: 'organization-home-store' }
  )
)

registerUserDataReset(STORAGE_KEY, () => {
  useOrganizationHomeStore.getState().reset()
  void useOrganizationHomeStore.persist.clearStorage()
})
