import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { sleep } from '@sim/utils/helpers'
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
  let db: ReturnType<typeof drizzle>

  beforeEach(async () => {
    client = postgres(readTestDatabaseUrl(), {
      max: 1,
      prepare: false,
      describe_unsafe: false,
      onnotice: () => undefined,
    })
    db = drizzle(client)
    await db.execute(sql`CREATE TEMP TABLE written (n int)`)
  })

  afterEach(async () => {
    await client.end({ timeout: 1 })
  })

  const written = async () =>
    (await db.execute<{ n: number }>(sql`SELECT n FROM written ORDER BY n`)).map((row) => row.n)

  it('refuses a write a branch issues after its sibling failed and the transaction rolled back', async () => {
    let late: Promise<unknown> | undefined
    const transaction = db.transaction(async (tx) => {
      await Promise.all([
        tx.execute(sql`SELECT 1 / 0`),
        (async () => {
          await sleep(100)
          late = tx.execute(sql`INSERT INTO written VALUES (1)`).then(
            () => 'ran',
            (error) => error
          )
        })(),
      ])
    })

    await expect(transaction).rejects.toThrow()
    await sleep(200)
    expect(await late).toMatchObject({ cause: { code: 'UNSAFE_TRANSACTION' } })
    await expect(written()).resolves.toEqual([])
  })

  it('refuses a query through a transaction handle kept after commit', async () => {
    let kept: Parameters<Parameters<typeof db.transaction>[0]>[0] | undefined
    await db.transaction(async (tx) => {
      kept = tx
      await tx.execute(sql`INSERT INTO written VALUES (1)`)
    })

    await expect(kept?.execute(sql`INSERT INTO written VALUES (2)`)).rejects.toMatchObject({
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
      refused = await savepoint
        ?.execute(sql`INSERT INTO written VALUES (1)`)
        .catch((error) => error)
      await tx.execute(sql`INSERT INTO written VALUES (2)`)
    })

    expect(refused).toMatchObject({ cause: { code: 'UNSAFE_TRANSACTION' } })
    await expect(written()).resolves.toEqual([2])
  })
})
