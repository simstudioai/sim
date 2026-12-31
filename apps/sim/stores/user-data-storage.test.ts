import { idbKeyvalMock, idbKeyvalMockFns } from '@sim/testing/mocks/idb-keyval.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('idb-keyval', () => idbKeyvalMock)

async function loadStorage() {
  vi.resetModules()
  return import('@/stores/user-data-storage')
}

describe('userDataStorage', () => {
  beforeEach(() => {
    idbKeyvalMockFns.store.clear()
  })

  it('writes nothing back after the erase, whatever queues the write', async () => {
    const { eraseUserDataStorage, userDataStorage } = await loadStorage()
    await userDataStorage.set('autosave-draft:file-1', { content: 'draft' })

    await eraseUserDataStorage()
    await userDataStorage.set('autosave-draft:file-1', { content: 'late draft' })
    await userDataStorage.update('sim:file-doc-pending:file-1', () => ({ documents: [] }))

    expect(idbKeyvalMockFns.store.size).toBe(0)
    expect(await userDataStorage.get('autosave-draft:file-1')).toBeUndefined()
  })

  it('stops reads and writes even when the erase itself fails', async () => {
    const { eraseUserDataStorage, userDataStorage } = await loadStorage()
    await userDataStorage.set('code-undo-redo-store', 'history')
    idbKeyvalMockFns.mockClear.mockRejectedValueOnce(new Error('IndexedDB unavailable'))

    await expect(eraseUserDataStorage()).rejects.toThrow('IndexedDB unavailable')
    await userDataStorage.set('terminal-console-store', 'rows')

    expect(await userDataStorage.get('code-undo-redo-store')).toBeUndefined()
    expect(idbKeyvalMockFns.store.has('terminal-console-store')).toBe(false)
  })

  it('leaves a browser with no user data without a database it never had', async () => {
    const { eraseUserDataStorage } = await loadStorage()
    vi.stubGlobal('indexedDB', { databases: async () => [{ name: 'another-app', version: 1 }] })

    await eraseUserDataStorage()

    expect(idbKeyvalMockFns.mockClear).not.toHaveBeenCalled()
  })
})
