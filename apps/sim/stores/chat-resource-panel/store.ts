import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'

/** The split an unresized panel opens at: half the chat area. */
const DEFAULT_PANEL_SHARE = 0.5

interface ChatResourcePanelState {
  /**
   * The open panel's share of the chat area beside the conversation, from 0 to 1. A share, not
   * pixels, so the split keeps its proportions as the window or sidebar changes width; the
   * layout clamps it so each side keeps its minimum.
   */
  share: number
  setShare: (share: number) => void
}

/** The chat resource panel's width, kept in this browser like every other side pane's. */
export const useChatResourcePanelStore = create<ChatResourcePanelState>()(
  devtools(
    persist(
      (set) => ({
        share: DEFAULT_PANEL_SHARE,
        setShare: (share) => {
          if (Number.isFinite(share)) set({ share: Math.min(1, Math.max(0, share)) })
        },
      }),
      {
        name: 'chat-resource-panel-state',
        /**
         * Hydrated from the panel's layout effect, so the server and the first client render both
         * lay the split out at the default share and the stored one applies before paint.
         */
        skipHydration: true,
        partialize: (state) => ({ share: state.share }),
      }
    ),
    { name: 'chat-resource-panel-store' }
  )
)
