'use client'

import { create } from 'zustand'
import { createJSONStorage, devtools, persist } from 'zustand/middleware'
import { registerUserDataReset } from '@/stores/user-data-reset-registry'

const STORAGE_KEY = 'sidebar-sections'

interface SidebarSectionsState {
  /** Titles of the sidebar sections the person closed. */
  collapsed: string[]
  setCollapsed: (title: string, collapsed: boolean) => void
}

/**
 * Which sidebar sections are closed, kept on the device across reloads and shared by both
 * shells, and cleared on sign-out like the other per-person stores. Hydration is skipped so the
 * server render and the first client render agree (every section open);
 * `useSidebarSectionCollapse` restores the saved state before paint.
 */
export const useSidebarSectionsStore = create<SidebarSectionsState>()(
  devtools(
    persist(
      (set) => ({
        collapsed: [],
        setCollapsed: (title, collapsed) =>
          set((state) => {
            const rest = state.collapsed.filter((entry) => entry !== title)
            return { collapsed: collapsed ? [...rest, title] : rest }
          }),
      }),
      {
        name: STORAGE_KEY,
        storage: createJSONStorage(() => localStorage),
        skipHydration: true,
        partialize: (state) => ({ collapsed: state.collapsed }),
        merge: (persisted, current) => {
          const saved = (persisted as Partial<SidebarSectionsState> | undefined)?.collapsed
          return {
            ...current,
            collapsed: Array.isArray(saved)
              ? saved.filter((entry): entry is string => typeof entry === 'string')
              : [],
          }
        },
      }
    ),
    { name: 'sidebar-sections-store' }
  )
)

registerUserDataReset(STORAGE_KEY, () => {
  useSidebarSectionsStore.setState({ collapsed: [] })
  void useSidebarSectionsStore.persist.clearStorage()
})
