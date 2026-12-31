'use client'

import { createLogger } from '@sim/logger'
import { clear, del, get, set, update } from 'idb-keyval'

const logger = createLogger('UserDataStorage')

/** Set while an erase has not finished, so the next page load finishes it before any read. */
const ERASE_PENDING_KEY = 'user-data-erase-pending'

/** Whether this page erased the store; it then reads and writes nothing until a full load. */
let erased = false

/** An erase a previous page left unfinished, which every operation waits for. */
let unfinishedErase: Promise<void> | null =
  typeof window !== 'undefined' && hasPendingErase() ? finishErase() : null

function hasPendingErase(): boolean {
  try {
    return localStorage.getItem(ERASE_PENDING_KEY) !== null
  } catch {
    return false
  }
}

async function finishErase(): Promise<void> {
  try {
    await clear()
    localStorage.removeItem(ERASE_PENDING_KEY)
  } catch (error) {
    logger.error('Failed to finish erasing the previous user data', { error })
  } finally {
    unfinishedErase = null
  }
}

function run<T>(operation: () => Promise<T>, whenErased: T): Promise<T> {
  const guarded = () => (erased ? Promise.resolve(whenErased) : operation())
  return unfinishedErase ? unfinishedErase.then(guarded) : guarded()
}

/**
 * IndexedDB storage for the signed-in user's confidential browser data: autosave drafts,
 * unsynced live-document edits, code undo history and terminal console rows. Everything in
 * idb-keyval's default store is that user's, so an identity boundary erases the store whole.
 */
export const userDataStorage = {
  get: <T>(key: string) => run(() => get<T>(key), undefined),
  set: (key: string, value: unknown) => run(() => set(key, value), undefined),
  del: (key: string) => run(() => del(key), undefined),
  update: <T>(key: string, updater: (value: T | undefined) => T) =>
    run(() => update<T>(key, updater), undefined),
}

/**
 * Erases the signed-in user's IndexedDB data at an identity boundary. From the call on, this
 * page reads and writes nothing more, so a write that a timer, an unmount or a page hide
 * queues afterwards cannot restore the data; every sign-in ends with a full page load, which
 * starts the next session's page with the store open. Writes already started commit before
 * the erase, because IndexedDB runs one store's transactions in the order they began. If the
 * erase fails, the next page load finishes it before reading anything.
 */
export async function eraseUserDataStorage(): Promise<void> {
  erased = true
  try {
    localStorage.setItem(ERASE_PENDING_KEY, '1')
  } catch {}
  await clear()
  try {
    localStorage.removeItem(ERASE_PENDING_KEY)
  } catch {}
}
