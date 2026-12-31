/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const idb = vi.hoisted(() => {
  const store = new Map<string, unknown>()
  return {
    store,
    failClear: false,
    get: async (key: string) => store.get(key),
    set: async (key: string, value: unknown) => {
      store.set(key, value)
    },
    del: async (key: string) => {
      store.delete(key)
    },
    update: async (key: string, updater: (value: unknown) => unknown) => {
      store.set(key, updater(store.get(key)))
    },
  }
})

vi.mock('idb-keyval', () => ({
  get: idb.get,
  set: idb.set,
  del: idb.del,
  update: idb.update,
  clear: async () => {
    if (idb.failClear) throw new Error('IndexedDB unavailable')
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
    idb.failClear = false
    localStorage.clear()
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

  it('finishes an erase the previous page could not, before the next page reads', async () => {
    idb.failClear = true
    const previousPage = await loadStorage()
    await previousPage.userDataStorage.set('code-undo-redo-store', 'history')
    await expect(previousPage.eraseUserDataStorage()).rejects.toThrow('IndexedDB unavailable')

    idb.failClear = false
    const nextPage = await loadStorage()

    expect(await nextPage.userDataStorage.get('code-undo-redo-store')).toBeUndefined()
    expect(idb.store.size).toBe(0)
    expect(localStorage.getItem('user-data-erase-pending')).toBeNull()
  })

  it('keeps the same user data across page loads when nothing was erased', async () => {
    const firstPage = await loadStorage()
    await firstPage.userDataStorage.set('autosave-draft:file-1', { content: 'draft' })

    const nextPage = await loadStorage()

    expect(await nextPage.userDataStorage.get('autosave-draft:file-1')).toEqual({
      content: 'draft',
    })
  })
})
