import { dbFor } from '@sim/db'
import { DB_POOL_PROFILES } from '@sim/db/pool-profiles'
import type { DbTransaction } from '@/lib/db/types'
import { ScimError } from '@/ee/scim/lib/protocol/errors'

/**
 * The connection pool directory writes run on. An identity provider pushes users and groups in
 * bursts, and each write waits on its organization's locks while it holds a connection; a pool
 * of its own bounds how many connections that burst takes from the rest of the app. Reads that
 * take no lock stay on the main pool, so they never queue behind a write waiting on a lock.
 */
const scimDb = dbFor('scim')

const POOL_SIZE = DB_POOL_PROFILES.scim.primaryMax

/**
 * How long a write waits for one of the pool's connections. postgres.js queues work for a busy
 * pool without any time limit, so the bound is kept here: past it the directory is told to retry,
 * as it is when a lock wait times out, instead of holding its request open.
 */
const CONNECTION_WAIT_MS = 3_000

let running = 0
const waiting: Array<() => void> = []

async function takeConnectionSlot(): Promise<void> {
  if (running < POOL_SIZE) {
    running++
    return
  }
  await new Promise<void>((resolve, reject) => {
    const admit = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      const index = waiting.indexOf(admit)
      if (index !== -1) waiting.splice(index, 1)
      reject(
        new ScimError(503, undefined, 'Directory writes are busy; retry shortly', {
          'Retry-After': '5',
        })
      )
    }, CONNECTION_WAIT_MS)
    waiting.push(admit)
  })
}

/** Hands the slot to the next waiting write, or frees it. */
function releaseConnectionSlot(): void {
  const next = waiting.shift()
  if (next) next()
  else running--
}

/** Runs a directory write in a transaction on the directory pool, or fails fast with a 503. */
export async function scimTransaction<T>(work: (tx: DbTransaction) => Promise<T>): Promise<T> {
  await takeConnectionSlot()
  try {
    return await scimDb.transaction(work)
  } finally {
    releaseConnectionSlot()
  }
}
