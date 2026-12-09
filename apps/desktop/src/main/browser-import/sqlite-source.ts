import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { ImportFailure } from '@/main/browser-import/types'

/**
 * Reads a Chrome SQLite database without touching the original.
 *
 * Chrome keeps its databases open and may hold a write-ahead log, so every
 * read works from a private copy: the source is only ever read, never opened
 * for writing and never locked, and the copy lives in a fresh temporary
 * directory removed on success, failure, and cancellation alike. Both the
 * cookie and password readers go through here so that guarantee is written
 * once rather than reimplemented per database.
 */

/** SQLite keeps recent writes beside the main file; sidecars are needed for a faithful copy. */
const SQLITE_SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal']

/** Runs `query` with BigInt reads, for statements against a browser database. */
export function allRows(
  database: DatabaseSync,
  query: string,
  params: readonly SQLInputValue[] = []
): Record<string, unknown>[] {
  const statement = database.prepare(query)
  // Chrome's microsecond timestamps overflow a JS number's safe integer
  // range, which this API rejects unless BigInt reads are enabled.
  statement.setReadBigInts(true)
  return statement.all(...params) as Record<string, unknown>[]
}

async function readCopy<T>(databasePath: string, read: (database: DatabaseSync) => T): Promise<T> {
  // Imported lazily: `node:sqlite` is only needed on the import path, and this
  // keeps module load working on runtimes that lack it.
  const { DatabaseSync } = await import('node:sqlite')

  let database: DatabaseSync
  try {
    database = new DatabaseSync(databasePath, { readOnly: true })
  } catch {
    // A write-ahead log that needs recovery cannot be opened read-only.
    // Reopening the *copy* writable is safe — Chrome's own file is not this one.
    try {
      database = new DatabaseSync(databasePath)
    } catch {
      throw new ImportFailure('profile-unreadable', 'Could not open the copied database.')
    }
  }

  try {
    return read(database)
  } catch {
    throw new ImportFailure('unsupported-schema', 'The Chrome table is not in a recognised shape.')
  } finally {
    database.close()
  }
}

/**
 * Copies `sourcePath` (plus any SQLite sidecars) to private temporary storage
 * and runs `query` with its bound `params` against the copy. The copy is
 * always deleted.
 */
export function queryBrowserDatabase(
  sourcePath: string,
  fileName: string,
  query: string,
  params: readonly SQLInputValue[] = []
): Promise<Record<string, unknown>[]> {
  return readBrowserDatabase(sourcePath, fileName, (database) => allRows(database, query, params))
}

/**
 * Copies `sourcePath` like {@link queryBrowserDatabase} and hands the copy to
 * `read`, for a reader that must inspect the schema before it queries. A throw
 * from `read` reports the schema as unrecognised.
 */
export async function readBrowserDatabase<T>(
  sourcePath: string,
  fileName: string,
  read: (database: DatabaseSync) => T
): Promise<T> {
  const staging = await mkdtemp(join(tmpdir(), 'sim-chrome-import-'))
  try {
    const workingCopy = join(staging, fileName)
    try {
      await copyFile(sourcePath, workingCopy)
    } catch {
      throw new ImportFailure('profile-unreadable', 'Could not read the Chrome database.')
    }
    for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
      // Absent sidecars are normal: they only exist while a transaction is live.
      await copyFile(`${sourcePath}${suffix}`, `${workingCopy}${suffix}`).catch(() => {})
    }
    return await readCopy(workingCopy, read)
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}
