import { createRequire } from 'node:module'
import { setImmediate } from 'node:timers/promises'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import postgres, { type Sql, type TransactionSql } from 'postgres'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const commonJsPostgres = createRequire(import.meta.url)('postgres') as typeof postgres

const ENDED = { code: 'UNSAFE_TRANSACTION' }

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

/**
 * `patches/postgres@3.4.9.patch` refuses a query sent through a transaction's handle once that
 * transaction is ending. Unpatched, such a query runs on whatever the connection does next: on its
 * own, or inside another caller's transaction. One connection makes any such leak visible here.
 */
describe.each([
  { build: 'ESM', create: postgres },
  { build: 'CommonJS', create: commonJsPostgres },
])('queries sent through an ended transaction ($build driver)', ({ create }) => {
  const table = `ended_transaction_${generateId().replaceAll('-', '')}`
  let admin: Sql
  let client: Sql

  beforeEach(async () => {
    const options = { prepare: false, onnotice: () => undefined }
    admin = create(readTestDatabaseUrl(), { ...options, max: 1 })
    client = create(readTestDatabaseUrl(), { ...options, max: 1 })
    await admin`CREATE TABLE ${admin(table)} (id text PRIMARY KEY)`
  })

  afterEach(async () => {
    await client.end({ timeout: 1 })
    await admin`DROP TABLE ${admin(table)}`
    await admin.end({ timeout: 1 })
  })

  const insert = (tx: TransactionSql, id: string) =>
    tx`INSERT INTO ${tx(table)} (id) VALUES (${id})`

  const savedIds = async () => {
    const rows = await client<{ id: string }[]>`SELECT id FROM ${client(table)} ORDER BY id`
    return rows.map((row) => row.id)
  }

  it('refuses a query from a parallel branch once a failed sibling is rolling back', async () => {
    let late: Promise<unknown> | undefined
    const transaction = client.begin(async (tx) => {
      await insert(tx, 'before')
      const failing = tx`SELECT 1 / ${0}::int`
      late = failing.catch(async () => {
        // The rollback is sent before this resumes, and its answer has yet to arrive.
        await setImmediate()
        await insert(tx, 'late')
      })
      await Promise.all([failing, late])
    })

    await expect(transaction).rejects.toMatchObject({ code: '22012' })
    await expect(late).rejects.toMatchObject(ENDED)
    await expect(savedIds()).resolves.toEqual([])
  })

  it('refuses a query sent after the commit, whether or not anything waits on it', async () => {
    const ran = deferred<TransactionSql>()
    await client.begin(async (tx) => {
      ran.resolve(tx)
      await Promise.all([insert(tx, 'a'), insert(tx, 'b')])
    })
    const handle = await ran.promise

    // Nothing handles this one, so a rejection it leaked would fail the run.
    insert(handle, 'ignored').execute()
    await expect(insert(handle, 'late')).rejects.toMatchObject(ENDED)
    await expect(handle.savepoint((nested) => insert(nested, 'nested'))).rejects.toMatchObject(
      ENDED
    )
    await expect(savedIds()).resolves.toEqual(['a', 'b'])
  })

  it('commits the queries sent before the callback returned, even when nothing awaits them', async () => {
    // One query at a time on the wire, so the rest are still queued when the callback returns.
    // The driver's types leave out `max_pipeline`, so it can't be written inline.
    const options = { max: 1, max_pipeline: 1, prepare: false }
    const oneAtATime = create(readTestDatabaseUrl(), options)
    try {
      await oneAtATime.begin(async (tx) => {
        for (const id of ['a', 'b', 'c', 'd']) insert(tx, id).execute()
      })
    } finally {
      await oneAtATime.end({ timeout: 1 })
    }

    await expect(savedIds()).resolves.toEqual(['a', 'b', 'c', 'd'])
  })

  it('keeps a savepoint still running when its transaction rolls back from sending anything more', async () => {
    let nested: Promise<unknown> | undefined
    const failure = new Error('sibling failed')
    const started = deferred<void>()
    const transaction = client.begin(async (tx) => {
      nested = tx.savepoint(async (inner) => {
        await insert(inner, 'inner')
        await started.promise
        await setImmediate()
        await insert(inner, 'late')
      })
      await Promise.all([
        nested,
        insert(tx, 'outer').then(() => {
          started.resolve()
          throw failure
        }),
      ])
    })

    await expect(transaction).rejects.toBe(failure)
    await expect(nested).rejects.toMatchObject(ENDED)
    await expect(savedIds()).resolves.toEqual([])
  })

  it("keeps a savepoint's own error when its transaction is already rolling back", async () => {
    let nested: Promise<unknown> | undefined
    const failure = new Error('sibling failed')
    const nestedFailure = new Error('savepoint failed')
    const started = deferred<void>()
    const transaction = client.begin(async (tx) => {
      nested = tx.savepoint(async () => {
        started.resolve()
        await setImmediate()
        throw nestedFailure
      })
      await Promise.all([nested, started.promise.then(() => Promise.reject(failure))])
    })

    await expect(transaction).rejects.toBe(failure)
    await expect(nested).rejects.toBe(nestedFailure)
  })

  it('refuses the handle of a rolled-back savepoint while its transaction carries on', async () => {
    await client.begin(async (tx) => {
      const ran = deferred<TransactionSql>()
      const failure = new Error('savepoint failed')
      const savepoint = tx.savepoint(async (inner) => {
        ran.resolve(inner)
        await insert(inner, 'inner')
        throw failure
      })
      await expect(savepoint).rejects.toBe(failure)
      await expect(insert(await ran.promise, 'late')).rejects.toMatchObject(ENDED)
      await tx.savepoint((inner) => insert(inner, 'second savepoint'))
      await insert(tx, 'outer')
    })

    await expect(savedIds()).resolves.toEqual(['outer', 'second savepoint'])
  })

  it('rejects the queries still queued when the connection drops', async () => {
    let queries: Promise<unknown>[] = []
    const transaction = client.begin(async (tx) => {
      const [{ pid }] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
      queries = [tx`SELECT pg_sleep(${60})`, insert(tx, 'queued'), insert(tx, 'also queued')]
      const settled = Promise.allSettled(queries)
      for (;;) {
        const [{ sleeping }] = await admin<{ sleeping: boolean }[]>`
          SELECT coalesce(bool_or(wait_event = 'PgSleep'), false) AS sleeping
          FROM pg_stat_activity WHERE pid = ${pid}`
        if (sleeping) break
        await sleep(10)
      }
      await admin`SELECT pg_terminate_backend(${pid})`
      await settled
    })

    await expect(transaction).rejects.toThrow()
    const [, ...queued] = await Promise.allSettled(queries)
    expect(queued).toMatchObject([
      { status: 'rejected', reason: { code: 'CONNECTION_CLOSED' } },
      { status: 'rejected', reason: { code: 'CONNECTION_CLOSED' } },
    ])
    await expect(savedIds()).resolves.toEqual([])
  })
})
