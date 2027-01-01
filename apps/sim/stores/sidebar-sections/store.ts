'use client'

import { create } from 'zustand'
import { createJSONStorage, devtools, persist } from 'zustand/middleware'
import {
  parseSidebarSectionsCookie,
  serializeSidebarSectionsCookie,
  SIDEBAR_SECTIONS_COOKIE,
} from '@/stores/sidebar-sections/cookie'
import { registerUserDataReset } from '@/stores/user-data-reset-registry'

const STORAGE_KEY = 'sidebar-sections'
const COOKIE_PATTERN = new RegExp(`(?:^|;\\s*)${SIDEBAR_SECTIONS_COOKIE}=([^;]*)`)

function readSidebarSectionsCookie(): string[] {
  if (typeof document === 'undefined') return []
  return parseSidebarSectionsCookie(document.cookie.match(COOKIE_PATTERN)?.[1])
}

interface SidebarSectionsState {
  /** Titles of the sidebar sections the person closed. */
  collapsed: string[]
  setCollapsed: (title: string, collapsed: boolean) => void
  reset: () => void
}

/**
 * Which sidebar sections are closed, kept on the device across reloads and shared by both
 * shells, and cleared on sign-out like the other per-person stores. Every change is mirrored to
 * the `sidebar_sections` cookie, which the server layouts read so the first paint already draws
 * them closed (`useSidebarSectionCollapse` reads it through `SidebarSectionsContext` until this
 * store hydrates). The store starts from the cookie, and `localStorage` hydration is skipped until
 * `useSidebarSectionCollapse` restores it before paint; a choice saved only in `localStorage`
 * (from before the cookie) moves into the cookie then.
 */
export const useSidebarSectionsStore = create<SidebarSectionsState>()(
  devtools(
    persist(
      (set) => ({
        collapsed: readSidebarSectionsCookie(),
        setCollapsed: (title, collapsed) =>
          set((state) => {
            const rest = state.collapsed.filter((entry) => entry !== title)
            return { collapsed: collapsed ? [...rest, title] : rest }
          }),
        reset: () => set({ collapsed: [] }),
      }),
      {
        name: STORAGE_KEY,
        version: 1,
        storage: createJSONStorage(() => localStorage),
        skipHydration: true,
        partialize: (state) => ({ collapsed: state.collapsed }),
        merge: (persisted, current) => {
          const saved = (persisted as Partial<SidebarSectionsState> | undefined)?.collapsed
          return {
            ...current,
            collapsed: Array.isArray(saved)
              ? saved.filter((entry): entry is string => typeof entry === 'string')
              : current.collapsed,
          }
        },
      }
    ),
    { name: 'sidebar-sections-store' }
  )
)

if (typeof document !== 'undefined') {
  useSidebarSectionsStore.subscribe((state, previous) => {
    if (state.collapsed === previous.collapsed) return
    document.cookie = `${SIDEBAR_SECTIONS_COOKIE}=${serializeSidebarSectionsCookie(state.collapsed)}; path=/; max-age=31536000; samesite=lax`
  })
}

registerUserDataReset(STORAGE_KEY, () => {
  useSidebarSectionsStore.getState().reset()
  void useSidebarSectionsStore.persist.clearStorage()
})
