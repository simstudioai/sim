import { readFile } from 'node:fs/promises'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { generateId } from '@sim/utils/id'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const schema = `sponsor_${generateId().replaceAll('-', '')}`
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
      '../../../../../packages/db/migrations/0493_sponsored_access_periods.sql',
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
describe('sponsorship migration constraints', () => {
  it('refuses activation without claim identity and nonpositive seat capacity', async () => {
    await expect(connection`INSERT INTO team_sponsorship (id, recipient_email, issuance_key, issuance_fingerprint, tier, duration_seconds, seat_cap, status, issuer, reason)
      VALUES ('invalid', 'recipient@example.test', 'invalid', 'f', 'team_6000', 100, 1, 'active', '{}', 'test')`).rejects.toMatchObject(
      { code: '23514' }
    )
    await expect(connection`INSERT INTO team_sponsorship (id, recipient_email, issuance_key, issuance_fingerprint, tier, duration_seconds, seat_cap, issuer, reason)
      VALUES ('capacity', 'recipient@example.test', 'capacity', 'f', 'team_6000', 100, 0, '{}', 'test')`).rejects.toMatchObject(
      { code: '23514' }
    )
  })
  it('retains claimed identity and dates when the live org and user are deleted', async () => {
    await connection`INSERT INTO organization VALUES ('org')`
    await connection`INSERT INTO "user" VALUES ('recipient')`
    await connection`INSERT INTO team_sponsorship (id, recipient_email, issuance_key, issuance_fingerprint, tier, duration_seconds, seat_cap, status, issuer, reason,
      organization_id, claimant_user_id, claimed_organization_id, claimed_user_id, claimed_workspace_id, setup_fingerprint, starts_at, ends_at)
      VALUES ('claimed', 'recipient@example.test', 'claimed', 'f', 'team_6000', 100, 2, 'active', '{}', 'test', 'org', 'recipient', 'org', 'recipient', 'workspace', 'setup', '2026-12-01T00:00:00Z', '2026-12-04T00:00:00Z')`
    await connection`DELETE FROM organization WHERE id = 'org'`
    await connection`DELETE FROM "user" WHERE id = 'recipient'`
    const [row] =
      await connection`SELECT organization_id, claimant_user_id, claimed_organization_id, claimed_user_id, claimed_workspace_id, status FROM team_sponsorship WHERE id = 'claimed'`
    expect(row).toEqual({
      organization_id: null,
      claimant_user_id: null,
      claimed_organization_id: 'org',
      claimed_user_id: 'recipient',
      claimed_workspace_id: 'workspace',
      status: 'active',
    })
  })
})
