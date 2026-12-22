import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres, { type Sql } from 'postgres'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * `patches/postgres@3.4.11.patch` refuses a query issued through a transaction's or savepoint's
 * handle once its callback has settled. Unpatched, such a query ran on the released connection
 * outside the transaction, so a write the transaction rolled back still committed.
 */
describe('queries through an ended transaction', () => {
  let client: Sql
  let gate: Sql
  let db: ReturnType<typeof drizzle>

  beforeEach(async () => {
    client = postgres(readTestDatabaseUrl(), {
      max: 1,
      prepare: false,
      describe_unsafe: false,
      onnotice: () => undefined,
    })
    gate = postgres(readTestDatabaseUrl(), { max: 1, onnotice: () => undefined })
    db = drizzle(client)
    await db.execute(sql`CREATE TEMP TABLE written (n int)`)
  })

  afterEach(async () => {
    await Promise.all([client.end({ timeout: 1 }), gate.end({ timeout: 1 })])
  })

  /** Runs a query now and settles with its error, or `'ran'`. */
  const outcome = (query: unknown): Promise<unknown> =>
    Promise.resolve(query).then(
      () => 'ran',
      (error) => error
    )

  /** Waits until `query` has failed and the transaction has seen it, so it has ended. */
  const afterFailure = async (query: Promise<unknown>) => {
    await query.catch(() => undefined)
    await new Promise((resolve) => setImmediate(resolve))
  }

  const written = async () =>
    (await db.execute<{ n: number }>(sql`SELECT n FROM written ORDER BY n`)).map((row) => row.n)

  it('refuses a write a branch issues after its sibling failed and the transaction rolled back', async () => {
    let late: Promise<unknown> | undefined
    const transaction = db.transaction(async (tx) => {
      const failing = tx.execute(sql`SELECT 1 / 0`).then(() => undefined)
      await Promise.all([
        failing,
        (async () => {
          await afterFailure(failing)
          late = outcome(tx.execute(sql`INSERT INTO written VALUES (1)`))
        })(),
      ])
    })

    await expect(transaction).rejects.toThrow()
    await afterFailure(Promise.resolve())
    expect(await late).toMatchObject({ cause: { code: 'UNSAFE_TRANSACTION' } })
    await expect(written()).resolves.toEqual([])
  })

  it('refuses a write from a savepoint still running when its transaction rolled back', async () => {
    let late: Promise<unknown> | undefined
    const transaction = db.transaction(async (tx) => {
      let savepointOpened = () => {}
      const opened = new Promise<void>((resolve) => {
        savepointOpened = resolve
      })
      const failing = opened.then(() => tx.execute(sql`SELECT 1 / 0`).then(() => undefined))
      await Promise.all([
        failing,
        tx.transaction(async (inner) => {
          savepointOpened()
          await afterFailure(failing)
          late = outcome(inner.execute(sql`INSERT INTO written VALUES (1)`))
          await late
        }),
      ])
    })

    await expect(transaction).rejects.toThrow()
    await afterFailure(Promise.resolve())
    expect(await late).toMatchObject({ cause: { code: 'UNSAFE_TRANSACTION' } })
    await expect(written()).resolves.toEqual([])
  })

  it('refuses a query through a handle kept from a callback that threw synchronously', async () => {
    let kept: postgres.TransactionSql | undefined
    const begun = await outcome(
      client.begin((tx) => {
        kept = tx
        throw new Error('abort')
      })
    )

    expect(begun).toBeInstanceOf(Error)
    expect(await outcome(kept?.unsafe('INSERT INTO written VALUES (1)'))).toMatchObject({
      code: 'UNSAFE_TRANSACTION',
    })
    await expect(written()).resolves.toEqual([])
  })

  it('refuses a query through a transaction handle kept after commit', async () => {
    let kept: Parameters<Parameters<typeof db.transaction>[0]>[0] | undefined
    await db.transaction(async (tx) => {
      kept = tx
      await tx.execute(sql`INSERT INTO written VALUES (1)`)
    })

    expect(
      await outcome(kept?.execute(sql`INSERT INTO written VALUES (2)`) ?? 'none')
    ).toMatchObject({
      cause: { code: 'UNSAFE_TRANSACTION' },
    })
    await expect(written()).resolves.toEqual([1])
  })

  it('refuses a query through a savepoint handle once the savepoint ended, and keeps the transaction', async () => {
    let refused: unknown
    await db.transaction(async (tx) => {
      let savepoint: Parameters<Parameters<typeof tx.transaction>[0]>[0] | undefined
      await tx.transaction(async (inner) => {
        savepoint = inner
      })
      refused = await outcome(savepoint?.execute(sql`INSERT INTO written VALUES (1)`) ?? 'none')
      await tx.execute(sql`INSERT INTO written VALUES (2)`)
    })

    expect(refused).toMatchObject({ cause: { code: 'UNSAFE_TRANSACTION' } })
    await expect(written()).resolves.toEqual([2])
  })

  it('rejects a query queued behind a running one when the connection drops', async () => {
    let running: Promise<unknown> | undefined
    let queued: Promise<unknown> | undefined
    const transaction = outcome(
      db.transaction(async (tx) => {
        const [row] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
        running = outcome(tx.execute(sql`SELECT pg_sleep(${5})`))
        queued = outcome(tx.execute(sql`SELECT ${'queued'}::text`))
        await gate`SELECT pg_terminate_backend(${Number(row?.pid)})`
        await running
      })
    )

    expect(await transaction).toBeInstanceOf(Error)
    expect(await running).toBeInstanceOf(Error)
    expect(await queued).toMatchObject({ cause: { code: 'CONNECTION_CLOSED' } })
  })

  it('keeps the error of a savepoint that fails while its transaction is rolling back', async () => {
    let savepoint: Promise<unknown> | undefined
    const transaction = db.transaction(async (tx) => {
      let savepointOpened = () => {}
      const opened = new Promise<void>((resolve) => {
        savepointOpened = resolve
      })
      const failing = opened.then(() => tx.execute(sql`SELECT 1 / 0`).then(() => undefined))
      savepoint = outcome(
        tx.transaction(async () => {
          savepointOpened()
          await afterFailure(failing)
          throw new Error('the savepoint failed')
        })
      )
      await Promise.all([failing, savepoint])
    })

    await expect(transaction).rejects.toThrow()
    expect(await savepoint).toMatchObject({ message: 'the savepoint failed' })
  })
})
