import { vi } from 'vitest'

/** The in-memory store behind {@link idbKeyvalMock}; clear it between tests that read it back. */
const store = new Map<string, unknown>()

/**
 * Controllable mock functions for `idb-keyval`, backed by one in-memory map. Each defaults to the
 * real behaviour against that map; override one with `mockResolvedValue` / `mockImplementation`.
 *
 * @example
 * ```ts
 * import { idbKeyvalMockFns } from '@sim/testing/mocks/idb-keyval.mock'
 *
 * beforeEach(() => idbKeyvalMockFns.store.clear())
 * expect(idbKeyvalMockFns.store.get('autosave-draft:file-1')).toEqual({ content: 'draft' })
 * ```
 */
export const idbKeyvalMockFns = {
  store,
  mockGet: vi.fn(async (key: string) => store.get(key)),
  mockSet: vi.fn(async (key: string, value: unknown) => {
    store.set(key, value)
  }),
  mockDel: vi.fn(async (key: string) => {
    store.delete(key)
  }),
  mockUpdate: vi.fn(async (key: string, updater: (value: unknown) => unknown) => {
    store.set(key, updater(store.get(key)))
  }),
  mockClear: vi.fn(async () => {
    store.clear()
  }),
}

/**
 * Static mock module for `idb-keyval` (the default store only).
 *
 * @example
 * ```ts
 * vi.mock('idb-keyval', () => idbKeyvalMock)
 * ```
 */
export const idbKeyvalMock = {
  get: idbKeyvalMockFns.mockGet,
  set: idbKeyvalMockFns.mockSet,
  del: idbKeyvalMockFns.mockDel,
  update: idbKeyvalMockFns.mockUpdate,
  clear: idbKeyvalMockFns.mockClear,
}
