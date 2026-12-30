import { create } from 'zustand'
import { persist } from 'zustand/middleware'
// client-boundary-allow: the default tab is picked at module init, before any surface
// seeds the deployment shape; moving it to the reader is a product call
import { isChatEnabled } from '@/lib/core/config/env-flags'
import { PANEL_WIDTH } from '@/stores/constants'
import type { PanelState, PanelTab } from '@/stores/panel/types'

/**
 * Default panel tab. Falls back to the toolbar when Chat is disabled, since the
 * copilot tab is not rendered then and would leave the panel body empty.
 */
const DEFAULT_TAB: PanelTab = isChatEnabled ? 'copilot' : 'toolbar'

const PANEL_TABS: readonly PanelTab[] = ['copilot', 'toolbar', 'editor']

export const usePanelStore = create<PanelState>()(
  persist(
    (set) => ({
      panelWidth: PANEL_WIDTH.DEFAULT,
      setPanelWidth: (width) => {
        // Only enforce minimum - maximum is enforced dynamically by the resize hook
        const clampedWidth = Math.max(PANEL_WIDTH.MIN, width)
        set({ panelWidth: clampedWidth })
        // Update CSS variable for immediate visual feedback
        if (typeof window !== 'undefined') {
          document.documentElement.style.setProperty('--panel-width', `${clampedWidth}px`)
        }
      },
      isMobilePanelOpen: false,
      setIsMobilePanelOpen: (open) => set({ isMobilePanelOpen: open }),
      activeTab: DEFAULT_TAB,
      setActiveTab: (tab) => {
        set({ activeTab: tab })
        // Remove data attribute once React takes control
        if (typeof document !== 'undefined') {
          document.documentElement.removeAttribute('data-panel-active-tab')
        }
      },
      _hasHydrated: false,
      setHasHydrated: (hasHydrated) => {
        set({ _hasHydrated: hasHydrated })
      },
    }),
    {
      name: 'panel-state',
      version: 1,
      /**
       * Version 1 removed the Code tab: a session left on it opens on the toolbar, matching the
       * blocking script in `app/layout.tsx`. A session with no stored tab keeps the default.
       */
      migrate: (persisted) => {
        const state = persisted as Omit<PanelState, 'activeTab'> & { activeTab?: string }
        const activeTab =
          state.activeTab === undefined
            ? DEFAULT_TAB
            : (PANEL_TABS.find((tab) => tab === state.activeTab) ?? 'toolbar')
        return { ...state, activeTab }
      },
      /**
       * Persist only the durable panel preferences. `activeTab` MUST be kept:
       * the blocking script in `app/layout.tsx` reads it from this persisted
       * `panel-state` entry to set `data-panel-active-tab` before hydration,
       * preventing a tab flash. The `_hasHydrated` hydration marker is
       * excluded.
       */
      partialize: (state) => ({
        panelWidth: state.panelWidth,
        activeTab: state.activeTab,
      }),
      onRehydrateStorage: () => (state) => {
        // Sync CSS variables with stored state after rehydration
        if (state && typeof window !== 'undefined') {
          document.documentElement.style.setProperty('--panel-width', `${state.panelWidth}px`)
          // Remove the data attribute so CSS rules stop interfering
          document.documentElement.removeAttribute('data-panel-active-tab')
        }
      },
    }
  )
)
