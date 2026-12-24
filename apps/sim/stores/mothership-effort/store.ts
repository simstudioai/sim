import { omit } from '@sim/utils/object'
import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import type { MothershipEffort } from '@/lib/mothership/model-options'

/** A chat's effort pick and the token that tells it apart from other picks of the same value. */
interface ChatEffortPick {
  effort: MothershipEffort
  pick: number
}

interface MothershipEffortState {
  /**
   * The effort picked on a chat surface whose chat does not exist yet. Its first send records
   * it on the new chat; leaving that surface unsent drops it.
   */
  newChatEffort: MothershipEffort | null
  setNewChatEffort: (effort: MothershipEffort | null) => void
  /**
   * Picks made in existing chats this session, by chat id. They win over the chat's loaded
   * value, so a detail refetch or a save still in flight never shows or sends an older one.
   */
  chatEfforts: Record<string, ChatEffortPick>
  /** Records a pick and returns its token for {@link MothershipEffortState.dropChatEffort}. */
  setChatEffort: (chatId: string, effort: MothershipEffort) => number
  /**
   * Drops a pick whose save failed, unless a newer pick replaced it, even one of the same value.
   * Returns whether it dropped the pick, which rolls the chat back to its saved effort.
   */
  dropChatEffort: (chatId: string, pick: number) => boolean
  /** Moves the new-chat pick onto the chat its first send created. */
  adoptNewChatEffort: (chatId: string, effort: MothershipEffort) => void
  reset: () => void
}

const initialState: Pick<MothershipEffortState, 'newChatEffort' | 'chatEfforts'> = {
  newChatEffort: null,
  chatEfforts: {},
}

/** Counts picks across chats so a token never repeats within a session. */
let lastChatEffortPick = 0

export const useMothershipEffortStore = create<MothershipEffortState>()(
  devtools(
    (set, get) => ({
      ...initialState,
      setNewChatEffort: (newChatEffort) => set({ newChatEffort }),
      setChatEffort: (chatId, effort) => {
        const pick = ++lastChatEffortPick
        set((state) => ({ chatEfforts: { ...state.chatEfforts, [chatId]: { effort, pick } } }))
        return pick
      },
      dropChatEffort: (chatId, pick) => {
        if (get().chatEfforts[chatId]?.pick !== pick) return false
        set((state) => ({ chatEfforts: omit(state.chatEfforts, [chatId]) }))
        return true
      },
      adoptNewChatEffort: (chatId, effort) => {
        const pick = ++lastChatEffortPick
        set((state) => ({
          newChatEffort: null,
          chatEfforts: { ...state.chatEfforts, [chatId]: { effort, pick } },
        }))
      },
      reset: () => set(initialState),
    }),
    { name: 'mothership-effort-store' }
  )
)
