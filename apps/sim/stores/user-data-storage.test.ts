import { beforeEach, describe, expect, it, vi } from 'vitest'

const idb = vi.hoisted(() => ({ store: new Map<string, unknown>(), clearFails: false, clears: 0 }))

vi.mock('idb-keyval', () => ({
  get: async (key: string) => idb.store.get(key),
  set: async (key: string, value: unknown) => {
    idb.store.set(key, value)
  },
  del: async (key: string) => {
    idb.store.delete(key)
  },
  update: async (key: string, updater: (value: unknown) => unknown) => {
    idb.store.set(key, updater(idb.store.get(key)))
  },
  clear: async () => {
    idb.clears++
    if (idb.clearFails) throw new Error('IndexedDB unavailable')
    idb.store.clear()
  },
}))

async function loadStorage() {
  vi.resetModules()
  return import('@/stores/user-data-storage')
}

describe('userDataStorage', () => {
  beforeEach(() => {
    idb.store.clear()
    idb.clearFails = false
    idb.clears = 0
  })

  it('writes nothing back after the erase, whatever queues the write', async () => {
    const { eraseUserDataStorage, userDataStorage } = await loadStorage()
    await userDataStorage.set('autosave-draft:file-1', { content: 'draft' })

    await eraseUserDataStorage()
    await userDataStorage.set('autosave-draft:file-1', { content: 'late draft' })
    await userDataStorage.update('sim:file-doc-pending:file-1', () => ({ documents: [] }))

    expect(idb.store.size).toBe(0)
    expect(await userDataStorage.get('autosave-draft:file-1')).toBeUndefined()
  })

  it('stops reads and writes even when the erase itself fails', async () => {
    const { eraseUserDataStorage, userDataStorage } = await loadStorage()
    await userDataStorage.set('code-undo-redo-store', 'history')
    idb.clearFails = true

    await expect(eraseUserDataStorage()).rejects.toThrow('IndexedDB unavailable')
    await userDataStorage.set('terminal-console-store', 'rows')

    expect(await userDataStorage.get('code-undo-redo-store')).toBeUndefined()
    expect(idb.store.has('terminal-console-store')).toBe(false)
  })

  it('leaves a browser with no user data without a database it never had', async () => {
    const { eraseUserDataStorage } = await loadStorage()
    vi.stubGlobal('indexedDB', { databases: async () => [{ name: 'another-app', version: 1 }] })

    await eraseUserDataStorage()

    expect(idb.clears).toBe(0)
  })
})
