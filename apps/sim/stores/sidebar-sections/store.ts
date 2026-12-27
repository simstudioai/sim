'use client'

import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import { registerUserDataReset } from '@/stores/user-data-reset-registry'

interface SidebarSectionsState {
  /** Titles of the sidebar sections the person closed. */
  collapsed: string[]
  setCollapsed: (title: string, collapsed: boolean) => void
  reset: () => void
}

/**
 * Which sidebar sections are closed, shared by both shells for this visit only: a reload opens
 * every section again, and sign-out clears it like the other per-person stores.
 */
export const useSidebarSectionsStore = create<SidebarSectionsState>()(
  devtools(
    (set) => ({
      collapsed: [],
      setCollapsed: (title, collapsed) =>
        set((state) => {
          const rest = state.collapsed.filter((entry) => entry !== title)
          return { collapsed: collapsed ? [...rest, title] : rest }
        }),
      reset: () => set({ collapsed: [] }),
    }),
    { name: 'sidebar-sections-store' }
  )
)

registerUserDataReset('sidebar-sections', () => useSidebarSectionsStore.getState().reset())
