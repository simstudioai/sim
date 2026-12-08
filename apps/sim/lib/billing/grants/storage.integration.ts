import { readFile } from 'node:fs/promises'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { generateId } from '@sim/utils/id'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const schema = `grant_migration_${generateId().replaceAll('-', '')}`
const connection = postgres(readTestDatabaseUrl(), {
  max: 1,
  prepare: false,
  connection: { search_path: schema },
  onnotice: () => undefined,
})
beforeAll(async () => {
  await connection.unsafe(`CREATE SCHEMA "${schema}"`)
  await connection.unsafe(
    'CREATE TABLE organization (id text PRIMARY KEY); CREATE TABLE "user" (id text PRIMARY KEY)'
  )
  const migration = await readFile(
    new URL(
      '../../../../../packages/db/migrations/0492_email_usage_credit_grants.sql',
      import.meta.url
    ),
    'utf8'
  )
  await connection.unsafe(
    migration.replaceAll('--> statement-breakpoint', '').replaceAll('"public".', `"${schema}".`)
  )
})
afterAll(async () => {
  await connection.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
  await connection.end()
})

describe('email grant migration invariants', () => {
  it('rejects spendable pending offers and non-conserving claimed balances', async () => {
    await expect(connection`INSERT INTO email_credit_grant (id, recipient_email, issuance_key, issuance_fingerprint, amount, remaining, issuer)
      VALUES ('bad-pending', 'x@example.test', 'bad-pending', 'request', 500, 500, '{}')`).rejects.toMatchObject(
      { code: '23514' }
    )
    await expect(connection`INSERT INTO email_credit_grant (id, recipient_email, issuance_key, issuance_fingerprint, amount, remaining, issuer, status, claimed_at, claimed_user_id, claimed_organization_id)
      VALUES ('bad-sum', 'x@example.test', 'bad-sum', 'request', 500, 499, '{}', 'claimed', now(), 'u', 'o')`).rejects.toMatchObject(
      { code: '23514' }
    )
  })
  it('rejects non-finite and negative receipt amounts', async () => {
    await connection`INSERT INTO email_credit_grant (id, recipient_email, issuance_key, issuance_fingerprint, amount, issuer)
      VALUES ('finite', 'x@example.test', 'finite', 'request', 500, '{}')`
    for (const amount of ['Infinity', '-Infinity', 'NaN', '-1']) {
      await expect(
        connection`INSERT INTO usage_credit_entry (id, grant_id, operation_id, kind, amount, actor) VALUES (${amount}, 'finite', ${amount}, 'consumed', ${amount}::numeric, '{}')`
      ).rejects.toMatchObject({ code: '23514' })
    }
  })
  it('retains a claimed receipt after target deletion and prevents cascading away its history', async () => {
    await connection`INSERT INTO organization VALUES ('org')`
    await connection`INSERT INTO "user" VALUES ('person')`
    await connection`INSERT INTO email_credit_grant (id, recipient_email, issuance_key, issuance_fingerprint, amount, remaining, issuer, status, claimed_at, claimed_user_id, claimed_organization_id, claimant_user_id, organization_id)
      VALUES ('claimed', 'x@example.test', 'claimed', 'request', 500, 500, '{}', 'claimed', now(), 'person', 'org', 'person', 'org')`
    await connection`INSERT INTO usage_credit_entry (id, grant_id, operation_id, kind, amount, actor) VALUES ('receipt', 'claimed', 'claim', 'claimed', 500, '{}')`
    await connection`DELETE FROM organization WHERE id = 'org'`
    await connection`DELETE FROM "user" WHERE id = 'person'`
    const [row] =
      await connection`SELECT organization_id, claimant_user_id, claimed_organization_id, claimed_user_id, status FROM email_credit_grant WHERE id = 'claimed'`
    expect(row).toEqual({
      organization_id: null,
      claimant_user_id: null,
      claimed_organization_id: 'org',
      claimed_user_id: 'person',
      status: 'claimed',
    })
    await expect(
      connection`DELETE FROM email_credit_grant WHERE id = 'claimed'`
    ).rejects.toMatchObject({ code: '23503' })
  })
})
