import { readFile } from 'node:fs/promises'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { generateId } from '@sim/utils/id'
import postgres from 'postgres'
import { afterAll, beforeAll, expect, it } from 'vitest'

const schema = `accounting_migration_${generateId().replaceAll('-', '')}`
const connection = postgres(readTestDatabaseUrl(), {
  max: 1,
  prepare: false,
  connection: { search_path: schema },
  onnotice: () => {},
})
beforeAll(async () => {
  await connection.unsafe(`CREATE SCHEMA "${schema}"`)
  await connection.unsafe(
    'CREATE TABLE organization (id text PRIMARY KEY); CREATE TABLE "user" (id text PRIMARY KEY)'
  )
  const migration = await readFile(
    new URL(
      '../../../../../packages/db/migrations/0493_sponsored_access_periods.sql',
      import.meta.url
    ),
    'utf8'
  )
  await connection.unsafe(
    migration.replaceAll('--> statement-breakpoint', '').replaceAll('"public".', `"${schema}".`)
  )
  await connection`INSERT INTO organization VALUES ('org')`
})
afterAll(async () => {
  await connection.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
  await connection.end()
})
it('enforces immutable period receipt uniqueness in the generated SQL', async () => {
  await connection`INSERT INTO organization_credit_period (id,organization_id,claimed_organization_id,accounting_identity,period_start,period_end,included_usage,weekly_refresh,seats)
    VALUES ('period','org','org','sponsor','2026-12-01','2027-01-01',80,0,2)`
  await expect(connection`INSERT INTO organization_credit_period (id,organization_id,claimed_organization_id,accounting_identity,period_start,period_end,included_usage,weekly_refresh,seats)
    VALUES ('duplicate','org','org','sponsor','2026-12-01','2027-01-01',80,0,2)`).rejects.toMatchObject(
    {
      code: '23505',
    }
  )
  await expect(
    connection`UPDATE organization_credit_period SET absorbed_overage=-1 WHERE id='period'`
  ).rejects.toMatchObject({ code: '23514' })
})

it('retains financial period receipts after the live organization is deleted', async () => {
  await connection`DELETE FROM organization WHERE id='org'`
  const [receipt] =
    await connection`SELECT organization_id,claimed_organization_id FROM organization_credit_period WHERE id='period'`
  expect(receipt).toEqual({ organization_id: null, claimed_organization_id: 'org' })
})
