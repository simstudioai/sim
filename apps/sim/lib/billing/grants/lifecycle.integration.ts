import type { AdminPrincipal, SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  adminServiceCredential,
  auditLog,
  emailCreditGrant,
  member,
  organization,
  subscription,
  usageCreditEntry,
  usageLog,
  user,
  userStats,
} from '@sim/db/schema'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { issueAdminCredential } from '@/lib/admin/credentials/application'
import { settleOrganizationCreditPeriod } from '@/lib/billing/accounting/period-settlement'
import { recordOriginalPeriodProducerUsage } from '@/lib/billing/accounting/producer-observations'
import { recordUsage } from '@/lib/billing/core/usage-log'
import { debitOrganizationCredits } from '@/lib/billing/credits/attribution'
import {
  bulkIssueCreditGrants,
  claimCreditGrant,
  editCreditGrant,
  issueCreditGrant,
  removeCreditGrant,
} from '@/lib/billing/grants/application/use-cases'
import { PATCH as editRoute } from '@/app/api/v1/admin/credit-grants/[grantId]/route'
import { POST as issueRoute, GET as listRoute } from '@/app/api/v1/admin/credit-grants/route'

vi.mock('@/lib/core/config/env-flags', () => ({
  ...envFlagsMock,
  isHosted: true,
  isBillingEnabled: true,
}))

const admin: AdminPrincipal = {
  kind: 'admin',
  credential: { kind: 'environment', humanEmail: 'operator@sim.test' },
  access: 'write',
}
const orgIds: string[] = []
const userIds: string[] = []
const grantIds: string[] = []
const credentialIds: string[] = []

async function fixture(verified = true, role = 'owner') {
  const userId = generateId()
  const orgId = generateId()
  const email = `${userId}@grant.test`
  orgIds.push(orgId)
  userIds.push(userId)
  await db.insert(user).values({
    id: userId,
    name: 'Grant test',
    email,
    emailVerified: verified,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(organization).values({
    id: orgId,
    name: 'Grant org',
    slug: orgId,
    creditBalance: '100',
    orgUsageLimit: '160',
  })
  await db
    .insert(member)
    .values({ id: generateId(), userId, organizationId: orgId, role, createdAt: new Date() })
  await db
    .insert(subscription)
    .values({ id: generateId(), referenceId: orgId, plan: 'team_6000', status: 'active', seats: 2 })
  const principal: SessionPrincipal = { kind: 'session', userId, sessionId: generateId() }
  return { orgId, email, principal }
}
async function issue(email: string) {
  const input = {
    issuanceKey: generateId(),
    recipientEmail: email,
    amountCents: 50_000,
    reason: 'Hackathon',
  }
  const result = await issueCreditGrant.execute({ principal: admin, input })
  grantIds.push(result.grant.id)
  return { input, ...result }
}
async function read(grantId: string, orgId: string) {
  const [grant] = await db.select().from(emailCreditGrant).where(eq(emailCreditGrant.id, grantId))
  const [org] = await db.select().from(organization).where(eq(organization.id, orgId))
  return { grant, balance: Number(org.creditBalance) }
}
afterAll(async () => {
  if (credentialIds.length) {
    await db.delete(auditLog).where(inArray(auditLog.resourceId, credentialIds))
    await db.delete(adminServiceCredential).where(inArray(adminServiceCredential.id, credentialIds))
  }
  if (grantIds.length) {
    await db.delete(auditLog).where(inArray(auditLog.resourceId, grantIds))
    await db.delete(usageCreditEntry).where(inArray(usageCreditEntry.grantId, grantIds))
    await db.delete(emailCreditGrant).where(inArray(emailCreditGrant.id, grantIds))
  }
  if (orgIds.length) {
    await db.delete(subscription).where(inArray(subscription.referenceId, orgIds))
    await db.delete(organization).where(inArray(organization.id, orgIds))
  }
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds))
})

async function accountingFixture() {
  const f = await fixture()
  const start = new Date('2026-12-01T00:00:00Z')
  const end = new Date('2027-01-01T00:00:00Z')
  await db
    .update(subscription)
    .set({
      periodStart: start,
      periodEnd: end,
      lastClosedPeriodStart: start,
      stripeSubscriptionId: `sub_${f.orgId}`,
      stripeCustomerId: `cus_${f.orgId}`,
    })
    .where(eq(subscription.referenceId, f.orgId))
  await db.insert(userStats).values({ id: generateId(), userId: f.principal.userId })
  const { grant } = await issue(f.email)
  const claimed = await claimCreditGrant.execute({
    principal: f.principal,
    input: { grantId: grant.id, organizationId: f.orgId },
  })
  const input = {
    grantId: grant.id,
    operationId: generateId(),
    expectedRevision: claimed.grant.revision,
    action: 'revoke' as const,
    reason: 'Reconcile then withdraw',
  }
  return { ...f, grant, input, start, end }
}

describe('email credit grants', () => {
  it('uses original producer weeks for late receipts instead of collapsing refresh allowances into delivery week', async () => {
    const f = await accountingFixture()
    const dates = [new Date('2026-12-03T00:00:00Z'), new Date('2026-12-12T00:00:00Z')]
    const observations: { id: string; cost: number; occurredAt: string }[] = []
    for (const date of dates) {
      const id = generateId()
      observations.push({ id, cost: 60, occurredAt: date.toISOString() })
    }
    await db.transaction((tx) =>
      recordOriginalPeriodProducerUsage(tx, {
        organizationId: f.orgId,
        userId: f.principal.userId,
        source: 'copilot',
        model: 'test',
        observations,
        resolvePeriod: () => ({
          organizationId: f.orgId,
          accountingIdentity: `sponsorship:${f.orgId}`,
          period: { start: f.start, end: f.end },
          includedUsageDollars: '80',
          weeklyRefreshDollars: '20',
          seats: 1,
        }),
      })
    )
    expect((await read(f.grant.id, f.orgId)).balance).toBe(600)
    const rows = await db.select().from(usageLog).where(eq(usageLog.billingEntityId, f.orgId))
    expect(rows.map((row) => row.createdAt.toISOString()).sort()).toEqual(
      dates.map((date) => date.toISOString())
    )
  })

  it('allocates delayed worker observations to their original months and rejects changed receipt costs', async () => {
    const f = await accountingFixture()
    const first = generateId()
    const second = generateId()
    const identity = `sponsorship:${generateId()}`
    const nextEnd = new Date('2027-02-01T00:00:00Z')
    await db
      .update(subscription)
      .set({ status: 'canceled' })
      .where(eq(subscription.referenceId, f.orgId))
    const observations = [
      { id: first, cost: 81, occurredAt: '2026-12-03T00:00:00.000Z' },
      { id: second, cost: 81, occurredAt: '2027-01-03T00:00:00.000Z' },
    ]
    const record = (items = observations) =>
      db.transaction((tx) =>
        recordOriginalPeriodProducerUsage(tx, {
          organizationId: f.orgId,
          userId: f.principal.userId,
          source: 'copilot',
          model: 'test',
          observations: items,
          resolvePeriod: (at) => ({
            organizationId: f.orgId,
            accountingIdentity: identity,
            period: at < f.end ? { start: f.start, end: f.end } : { start: f.end, end: nextEnd },
            includedUsageDollars: '80',
            weeklyRefreshDollars: '0',
            seats: 2,
          }),
        })
      )
    expect(await record()).toEqual({ recorded: 2, periods: 2 })
    expect((await read(f.grant.id, f.orgId)).balance).toBe(598)
    expect(await record()).toEqual({ recorded: 0, periods: 0 })
    await expect(record([{ ...observations[0], cost: 82 }])).rejects.toThrow(
      'Producer observation changed after settlement'
    )
    const rows = await db.select().from(usageLog).where(eq(usageLog.billingEntityId, f.orgId))
    expect(rows.map((row) => row.billingPeriodStart?.toISOString()).sort()).toEqual([
      f.start.toISOString(),
      f.end.toISOString(),
    ])
    expect((await read(f.grant.id, f.orgId)).balance).toBe(598)
  })

  it('settles immutable original periods and never charges previously absorbed overshoot to a later grant', async () => {
    const f = await accountingFixture()
    const context = {
      organizationId: f.orgId,
      accountingIdentity: `sponsorship:${generateId()}`,
      period: { start: f.start, end: f.end },
      includedUsageDollars: '80',
      weeklyRefreshDollars: '0',
      seats: 2,
    }
    await recordUsage({
      userId: f.principal.userId,
      billingEntity: { type: 'organization', id: f.orgId },
      billingPeriod: { ...context.period, source: 'sponsorship' },
      sponsoredAccounting: context,
      entries: [
        { category: 'model', source: 'workflow', description: 'Original period cost', cost: 730 },
      ],
    })
    const settle = () => db.transaction((tx) => settleOrganizationCreditPeriod(tx, context))
    const receipts = await Promise.all([settle(), settle()])
    for (const receipt of receipts)
      expect(receipt).toMatchObject({
        creditsApplied: '600',
        absorbedOverage: '50',
        overageOwed: '650',
      })
    expect((await read(f.grant.id, f.orgId)).balance).toBe(0)
    const later = await issue(f.email)
    await claimCreditGrant.execute({
      principal: f.principal,
      input: { grantId: later.grant.id, organizationId: f.orgId },
    })
    await settle()
    expect((await read(later.grant.id, f.orgId)).balance).toBe(500)
    await expect(
      db.transaction((tx) =>
        settleOrganizationCreditPeriod(tx, { ...context, includedUsageDollars: '90' })
      )
    ).rejects.toThrow('Original accounting period terms changed')
    const next = { ...context, period: { start: f.end, end: new Date('2027-02-01T00:00:00Z') } }
    await recordUsage({
      userId: f.principal.userId,
      billingEntity: { type: 'organization', id: f.orgId },
      billingPeriod: { ...next.period, source: 'sponsorship' },
      sponsoredAccounting: next,
      entries: [
        { category: 'model', source: 'workflow', description: 'Next period cost', cost: 81 },
      ],
    })
    expect(await db.transaction((tx) => settleOrganizationCreditPeriod(tx, next))).toMatchObject({
      creditsApplied: '1',
      absorbedOverage: '0',
      overageOwed: '1',
    })
    // Original terms remain valid after access expires; no subscription/access read participates.
    await db
      .update(subscription)
      .set({ status: 'canceled' })
      .where(eq(subscription.referenceId, f.orgId))
    await settle()
    expect((await read(later.grant.id, f.orgId)).balance).toBe(499)
  })

  it('refuses a grant that would turn a finite usage cap into the unlimited sentinel', async () => {
    const { email, orgId, principal } = await fixture()
    const { grant } = await issue(email)
    await db.update(organization).set({ orgUsageLimit: '999900' }).where(eq(organization.id, orgId))
    await expect(
      claimCreditGrant.execute({ principal, input: { grantId: grant.id, organizationId: orgId } })
    ).rejects.toThrow('finite usage limit')
    expect((await read(grant.id, orgId)).balance).toBe(100)
  })
  it('allows full-access edits and refuses read-only mutations through the HTTP boundary', async () => {
    const credential = await issueAdminCredential.execute({
      principal: admin,
      input: { name: 'Grant issuing agent', access: 'write', expiresInDays: 1 },
    })
    credentialIds.push(credential.credential.id)
    const headers = {
      Authorization: `Bearer ${credential.secret}`,
      'Content-Type': 'application/json',
    }
    const issued = await issueRoute(
      new NextRequest('http://localhost/api/v1/admin/credit-grants', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          issuanceKey: generateId(),
          recipientEmail: 'agent-recipient@grant.test',
          amountCents: 50000,
        }),
      })
    )
    expect(issued.status).toBe(200)
    const { grant } = await issued.json()
    grantIds.push(grant.id)
    const readonly = await issueAdminCredential.execute({
      principal: admin,
      input: { name: 'Read-only agent', access: 'read', expiresInDays: 1 },
    })
    credentialIds.push(readonly.credential.id)
    const listed = await listRoute(
      new NextRequest(
        'http://localhost/api/v1/admin/credit-grants?email=agent-recipient%40grant.test',
        { headers: { Authorization: `Bearer ${readonly.secret}` } }
      )
    )
    expect(listed.status).toBe(200)
    expect((await listed.json()).grants.some((row: { id: string }) => row.id === grant.id)).toBe(
      true
    )
    const edited = await editRoute(
      new NextRequest(`http://localhost/api/v1/admin/credit-grants/${grant.id}`, {
        method: 'PATCH',
        headers: { ...headers, Authorization: `Bearer ${readonly.secret}` },
        body: JSON.stringify({
          operationId: generateId(),
          expectedRevision: 1,
          recipientEmail: grant.recipientEmail,
          amountCents: 1,
        }),
      }),
      { params: Promise.resolve({ grantId: grant.id }) }
    )
    expect(edited.status).toBe(403)
    const [persisted] = await db
      .select()
      .from(emailCreditGrant)
      .where(eq(emailCreditGrant.id, grant.id))
    expect(persisted.amount).toBe('500')
    const fullEdit = await editRoute(
      new NextRequest(`http://localhost/api/v1/admin/credit-grants/${grant.id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          operationId: generateId(),
          expectedRevision: 1,
          recipientEmail: grant.recipientEmail,
          amountCents: 100,
        }),
      }),
      { params: Promise.resolve({ grantId: grant.id }) }
    )
    expect(fullEdit.status).toBe(200)
  })

  it('reports row failures and retries a partially successful bulk without duplicate awards', async () => {
    const input = {
      rows: [
        { issuanceKey: generateId(), recipientEmail: 'bulk@grant.test', amountCents: 50000 },
        { recipientEmail: 'invalid', amountCents: -1 },
      ],
    }
    const first = await bulkIssueCreditGrants.execute({ principal: admin, input })
    for (const result of first.results) if (result.ok) grantIds.push(result.grant.id)
    expect(first.processed).toBe(2)
    expect(first.results.map((row) => row.ok)).toEqual([true, false])
    expect(await bulkIssueCreditGrants.execute({ principal: admin, input })).toEqual(first)
  })
  it('deduplicates issuance permanently, rejects a changed retry, and allows intentional top-ups', async () => {
    const { email } = await fixture()
    const first = await issue(email)
    expect(
      (await issueCreditGrant.execute({ principal: admin, input: first.input })).grant.id
    ).toBe(first.grant.id)
    await expect(
      issueCreditGrant.execute({ principal: admin, input: { ...first.input, amountCents: 1 } })
    ).rejects.toThrow('different')
    expect((await issue(email)).grant.id).not.toBe(first.grant.id)
  })

  it.each(['canceled', 'incomplete_expired', 'absent'])(
    'removes immediately for a %s paid lifecycle and caps partial removal',
    async (status) => {
      const f = await accountingFixture()
      if (status === 'absent')
        await db.delete(subscription).where(eq(subscription.referenceId, f.orgId))
      else
        await db.update(subscription).set({ status }).where(eq(subscription.referenceId, f.orgId))
      const input = { ...f.input, action: 'remove_balance' as const, amountCents: 90_000 }
      const result = await removeCreditGrant.execute({ principal: admin, input })
      expect(result.grant).toMatchObject({
        status: 'claimed',
        remaining: '0',
        spent: '0',
        removed: '500',
      })
      expect((await read(f.grant.id, f.orgId)).balance).toBe(100)
      expect(await removeCreditGrant.execute({ principal: admin, input })).toEqual(result)
      await expect(
        removeCreditGrant.execute({
          principal: admin,
          input: { ...input, operationId: generateId() },
        })
      ).rejects.toThrow('Grant changed')
    }
  )

  it('claims once and removes immediately despite accrued usage, deduplicating concurrent requests', async () => {
    const { email, orgId, principal } = await fixture()
    const { grant } = await issue(email.toUpperCase())
    const args = { principal, input: { grantId: grant.id, organizationId: orgId } }
    await Promise.all([claimCreditGrant.execute(args), claimCreditGrant.execute(args)])
    expect((await read(grant.id, orgId)).balance).toBe(600)
    await db.transaction((tx) => debitOrganizationCredits(tx, orgId, '200', 'threshold'))
    await db.insert(usageLog).values({
      id: generateId(),
      userId: principal.userId,
      category: 'model',
      source: 'workflow',
      description: 'Accrued below-threshold usage',
      cost: '50',
      billingEntityType: 'organization',
      billingEntityId: orgId,
      billingPeriodStart: new Date('2026-12-01T00:00:00Z'),
      billingPeriodEnd: new Date('2027-01-01T00:00:00Z'),
    })
    const before = await read(grant.id, orgId)
    const input = {
      grantId: grant.id,
      operationId: generateId(),
      expectedRevision: before.grant.revision,
      action: 'revoke' as const,
      reason: 'Withdraw award',
    }
    await Promise.all([
      removeCreditGrant.execute({ principal: admin, input }),
      removeCreditGrant.execute({ principal: admin, input }),
    ])
    const after = await read(grant.id, orgId)
    expect(after.balance).toBe(100)
    expect(after.grant).toMatchObject({
      status: 'revoked',
      remaining: '0',
      spent: '200',
      removed: '300',
    })
    await expect(claimCreditGrant.execute(args)).rejects.toThrow('Grant is revoked')
    const audit = await db.select().from(auditLog).where(eq(auditLog.resourceId, grant.id))
    expect(audit).toHaveLength(1)
    expect(audit[0].action).toBe('credit.removed')
    await db.transaction((tx) => debitOrganizationCredits(tx, orgId, '50', 'threshold'))
    expect((await read(grant.id, orgId)).balance).toBe(50)
  })

  it('refuses unverified, mismatched, non-owner and non-session recipients without changing balance', async () => {
    for (const mode of ['unverified', 'mismatch', 'member', 'api-key']) {
      const { email, orgId, principal } = await fixture(
        mode !== 'unverified',
        mode === 'member' ? 'member' : 'owner'
      )
      const { grant } = await issue(mode === 'mismatch' ? 'other@grant.test' : email)
      await expect(
        claimCreditGrant.execute({
          principal:
            mode === 'api-key'
              ? {
                  kind: 'personal_api_key',
                  userId: principal.userId,
                  keyId: generateId(),
                  access: 'write',
                }
              : principal,
          input: { grantId: grant.id, organizationId: orgId },
        })
      ).rejects.toThrow()
      expect((await read(grant.id, orgId)).balance).toBe(100)
    }
  })

  it('prevents stale edits, claimed amount changes and revoked pending claims', async () => {
    const { email, orgId, principal } = await fixture()
    const { grant } = await issue(email)
    const input = {
      grantId: grant.id,
      operationId: generateId(),
      expectedRevision: 1,
      recipientEmail: email,
      amountCents: 25_000,
      reason: 'Correct amount',
    }
    await editCreditGrant.execute({ principal: admin, input })
    await expect(
      editCreditGrant.execute({ principal: admin, input: { ...input, operationId: generateId() } })
    ).rejects.toThrow('changed')
    await removeCreditGrant.execute({
      principal: admin,
      input: {
        grantId: grant.id,
        operationId: generateId(),
        expectedRevision: 2,
        action: 'revoke',
        reason: null,
      },
    })
    await expect(
      claimCreditGrant.execute({ principal, input: { grantId: grant.id, organizationId: orgId } })
    ).rejects.toThrow('revoked')
    expect((await read(grant.id, orgId)).balance).toBe(100)
    const second = await issue(email)
    await claimCreditGrant.execute({
      principal,
      input: { grantId: second.grant.id, organizationId: orgId },
    })
    await expect(
      editCreditGrant.execute({
        principal: admin,
        input: {
          ...input,
          grantId: second.grant.id,
          operationId: generateId(),
          expectedRevision: 2,
        },
      })
    ).rejects.toThrow('claimed')
  })

  it('serializes partial removal and settlement without spending removed funds', async () => {
    const { email, orgId, principal } = await fixture()
    const { grant } = await issue(email)
    await claimCreditGrant.execute({
      principal,
      input: { grantId: grant.id, organizationId: orgId },
    })
    await Promise.all([
      removeCreditGrant.execute({
        principal: admin,
        input: {
          grantId: grant.id,
          operationId: generateId(),
          expectedRevision: 2,
          action: 'remove_balance',
          amountCents: 10_000,
          reason: 'Correction',
        },
      }),
      db.transaction((tx) => debitOrganizationCredits(tx, orgId, '250', 'cycle_close')),
    ])
    const result = await read(grant.id, orgId)
    expect(result.balance).toBe(250)
    expect(result.grant).toMatchObject({
      remaining: '150',
      spent: '250',
      removed: '100',
      status: 'claimed',
    })
  })
})
