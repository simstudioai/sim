'use client'

import { clear, del, get, set, update } from 'idb-keyval'

/** The database idb-keyval's default store lives in. */
const USER_DATA_DATABASE = 'keyval-store'

/** Whether this page erased the store; it then reads and writes nothing until a full load. */
let erased = false

function run<T>(operation: () => Promise<T>): Promise<T | undefined> {
  return erased ? Promise.resolve(undefined) : operation()
}

/**
 * IndexedDB storage for the signed-in user's confidential browser data: autosave drafts,
 * unsynced live-document edits, code undo history and terminal console rows. Everything in
 * idb-keyval's default store is that user's, so the end of a session erases the store whole.
 */
export const userDataStorage = {
  get: <T>(key: string) => run(() => get<T>(key)),
  set: (key: string, value: unknown) => run(() => set(key, value)),
  del: (key: string) => run(() => del(key)),
  update: <T>(key: string, updater: (value: T | undefined) => T) =>
    run(() => update<T>(key, updater)),
}

/**
 * Erases the signed-in user's IndexedDB data when their session ends. From the call on, this page
 * reads and writes nothing more, so a write that a timer, an unmount or a page hide queues
 * afterwards cannot restore the data; every sign-in ends with a full page load, which starts the
 * next session's page with the store open. Writes already started commit before the erase,
 * because IndexedDB runs one store's transactions in the order they began.
 */
export async function eraseUserDataStorage(): Promise<void> {
  erased = true
  // Clearing opens the database, which would create one for a visitor who never had any.
  const databases = await globalThis.indexedDB?.databases?.().catch(() => undefined)
  if (databases && !databases.some((database) => database.name === USER_DATA_DATABASE)) return
  await clear()
}
