import { db } from '@sim/db'
import { emailCreditGrant, organization, usageCreditEntry } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, describe, expect, it } from 'vitest'
import { debitOrganizationCredits } from '@/lib/billing/credits/attribution'

const organizationIds: string[] = []
const grantIds: string[] = []

async function fixture(balance = '600') {
  const id = generateId()
  organizationIds.push(id)
  await db
    .insert(organization)
    .values({ id, name: 'Grant attribution test', slug: id, creditBalance: balance })
  return id
}

async function award(organizationId: string, amount = '500', claimedAt = new Date()) {
  const id = generateId()
  grantIds.push(id)
  await db.insert(emailCreditGrant).values({
    id,
    recipientEmail: 'recipient@example.test',
    amount,
    remaining: amount,
    issuanceKey: id,
    issuanceFingerprint: id,
    status: 'claimed',
    organizationId,
    claimedOrganizationId: organizationId,
    claimedUserId: 'retained-user',
    claimedAt,
    issuer: { kind: 'admin' },
  })
  return id
}

async function balances(orgId: string, grantId: string) {
  const [org] = await db.select().from(organization).where(eq(organization.id, orgId))
  const [grant] = await db.select().from(emailCreditGrant).where(eq(emailCreditGrant.id, grantId))
  return {
    balance: Number(org.creditBalance),
    remaining: Number(grant.remaining),
    spent: Number(grant.spent),
  }
}

async function receipts(grantId: string) {
  const rows = await db.select().from(usageCreditEntry).where(eq(usageCreditEntry.grantId, grantId))
  return rows
    .map((row) => ({ kind: row.kind, amount: Number(row.amount), source: row.actor.source }))
    .sort((a, b) => a.amount - b.amount)
}

afterAll(async () => {
  if (grantIds.length) {
    await db.delete(usageCreditEntry).where(inArray(usageCreditEntry.grantId, grantIds))
    await db.delete(emailCreditGrant).where(inArray(emailCreditGrant.id, grantIds))
  }
  if (organizationIds.length)
    await db.delete(organization).where(inArray(organization.id, organizationIds))
})

describe('organization credit attribution', () => {
  it('spends the oldest claimed award before unrelated balance and preserves sub-micro-dollar precision', async () => {
    const orgId = await fixture()
    const older = await award(orgId, '200', new Date('2026-01-01'))
    const newer = await award(orgId, '300', new Date('2026-02-01'))
    await db.transaction((tx) => debitOrganizationCredits(tx, orgId, '250.0000001', 'threshold'))
    expect(await balances(orgId, older)).toEqual({ balance: 349.9999999, remaining: 0, spent: 200 })
    expect(await balances(orgId, newer)).toEqual({
      balance: 349.9999999,
      remaining: 249.9999999,
      spent: 50.0000001,
    })
    await db.transaction((tx) => debitOrganizationCredits(tx, orgId, '300', 'cycle_close'))
    expect(await balances(orgId, newer)).toEqual({ balance: 49.9999999, remaining: 0, spent: 300 })
    expect(await receipts(older)).toEqual([{ kind: 'consumed', amount: 200, source: 'threshold' }])
    expect(await receipts(newer)).toEqual([
      { kind: 'consumed', amount: 50.0000001, source: 'threshold' },
      { kind: 'consumed', amount: 249.9999999, source: 'cycle_close' },
    ])
  })

  it('serializes independent settlements without overdrawing or spending a grant twice', async () => {
    const orgId = await fixture()
    const grantId = await award(orgId)
    const results = await Promise.all([
      db.transaction((tx) => debitOrganizationCredits(tx, orgId, '400', 'threshold')),
      db.transaction((tx) => debitOrganizationCredits(tx, orgId, '400', 'final_settlement')),
    ])
    expect(results.map(Number).reduce((a, b) => a + b, 0)).toBe(600)
    expect(await balances(orgId, grantId)).toEqual({ balance: 0, remaining: 0, spent: 500 })
    expect((await receipts(grantId)).map(({ kind, amount }) => ({ kind, amount }))).toEqual([
      { kind: 'consumed', amount: 100 },
      { kind: 'consumed', amount: 400 },
    ])
  })

  it('rolls back entries, grant counters and aggregate with its enclosing settlement', async () => {
    const orgId = await fixture()
    const grantId = await award(orgId)
    await expect(
      db.transaction(async (tx) => {
        await debitOrganizationCredits(tx, orgId, '200', 'threshold')
        throw new Error('settlement failed')
      })
    ).rejects.toThrow('settlement failed')
    expect(await balances(orgId, grantId)).toEqual({ balance: 600, remaining: 500, spent: 0 })
    expect(
      await db.select().from(usageCreditEntry).where(eq(usageCreditEntry.grantId, grantId))
    ).toEqual([])
  })
})
