import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import type { SearchData, SearchModalState } from '@/stores/modals/search/types'

const initialData: SearchData = {
  blocks: [],
  tools: [],
  triggers: [],
  toolOperations: [],
  isInitialized: false,
}

export const useSearchModalStore = create<SearchModalState>()(
  devtools(
    (set, _) => ({
      isOpen: false,
      isIndexRequested: false,
      data: initialData,

      setOpen: (open: boolean) => {
        set(open ? { isOpen: true, isIndexRequested: true } : { isOpen: false })
      },

      open: () => {
        set({ isOpen: true, isIndexRequested: true })
      },

      close: () => {
        set({ isOpen: false })
      },

      requestIndex: () => {
        set({ isIndexRequested: true })
      },

      setData: (data: SearchData) => {
        set({ data })
      },
    }),
    { name: 'search-modal-store' }
  )
)
