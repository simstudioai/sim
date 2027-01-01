import { createLogger } from '@sim/logger'
import type { StateStorage } from 'zustand/middleware'
import { userDataStorage } from '@/stores/user-data-storage'

const logger = createLogger('CodeUndoRedoStorage')

export const codeUndoRedoStorage: StateStorage = {
  getItem: async (name: string): Promise<string | null> => {
    if (typeof window === 'undefined') return null
    try {
      const value = await userDataStorage.get<string>(name)
      return value ?? null
    } catch (error) {
      logger.warn('IndexedDB read failed', { name, error })
      return null
    }
  },

  setItem: async (name: string, value: string): Promise<void> => {
    if (typeof window === 'undefined') return
    try {
      await userDataStorage.set(name, value)
    } catch (error) {
      logger.warn('IndexedDB write failed', { name, error })
    }
  },

  removeItem: async (name: string): Promise<void> => {
    if (typeof window === 'undefined') return
    try {
      await userDataStorage.del(name)
    } catch (error) {
      logger.warn('IndexedDB delete failed', { name, error })
    }
  },
}
