import type { AdminPrincipal, SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  auditLog,
  emailCreditGrant,
  organization,
  organizationCreditPeriod,
  project,
  subscription,
  teamSponsorship,
  usageCreditEntry,
  usageLog,
  user,
  workspace,
} from '@sim/db/schema'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, describe, expect, it, vi } from 'vitest'
import {
  assertBillingAttributionSnapshot,
  checkAttributedUsageLimits,
  createAttributedBillingRequestEnvelope,
  resolveBillingAttribution,
} from '@/lib/billing/core/attribution'
import { getBillingPeriodUsageCost, recordUsage } from '@/lib/billing/core/usage-log'
import { computeBillingPeriodUsageWithWeeklyRefresh } from '@/lib/billing/credits/weekly-refresh'
import {
  claimCreditGrant,
  issueCreditGrant,
  removeCreditGrant,
} from '@/lib/billing/grants/application/use-cases'
import { issueSponsorship, setupSponsorship } from '@/lib/billing/sponsorships/application'
import { env } from '@/lib/core/config/env'
import { POST as callbackRoute } from '@/app/api/billing/update-cost/route'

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
const users: string[] = []
const orgs: string[] = []
const grants: string[] = []
const sponsors: string[] = []
async function fixture() {
  const id = generateId()
  const email = `${id}@sponsor.test`
  users.push(id)
  await db.insert(user).values({
    id,
    email,
    name: 'Sponsored accounting',
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  const principal: SessionPrincipal = { kind: 'session', userId: id, sessionId: generateId() }
  const grant = await issueCreditGrant.execute({
    principal: admin,
    input: {
      issuanceKey: generateId(),
      recipientEmail: email,
      amountCents: 50000,
      reason: 'Accounting proof',
    },
  })
  grants.push(grant.grant.id)
  const award = await issueSponsorship.execute({
    principal: admin,
    input: {
      issuanceKey: generateId(),
      recipientEmail: email,
      tier: 'team_6000',
      durationSeconds: 86400 * 60,
      seatCap: 1,
      reason: 'Accounting proof',
    },
  })
  sponsors.push(award.sponsorshipId)
  const setup = await setupSponsorship.execute({
    principal,
    input: {
      sponsorshipId: award.sponsorshipId,
      grantId: grant.grant.id,
      organizationName: 'Accounting org',
      workspaceName: 'Fresh',
    },
  })
  if (!setup.organizationId || !setup.workspaceId) throw new Error('Setup failed')
  orgs.push(setup.organizationId)
  const attribution = await resolveBillingAttribution({
    actorUserId: id,
    workspaceId: setup.workspaceId,
  })
  return {
    id,
    principal,
    grantId: grant.grant.id,
    sponsorshipId: award.sponsorshipId,
    orgId: setup.organizationId,
    workspaceId: setup.workspaceId,
    attribution,
  }
}
async function state(f: Awaited<ReturnType<typeof fixture>>) {
  const [org] = await db.select().from(organization).where(eq(organization.id, f.orgId))
  const [grant] = await db.select().from(emailCreditGrant).where(eq(emailCreditGrant.id, f.grantId))
  return { org, grant }
}

function callback(f: Awaited<ReturnType<typeof fixture>>) {
  const envelope = createAttributedBillingRequestEnvelope(f.attribution)
  return (cost: number, extra: Record<string, unknown>) =>
    callbackRoute(
      new NextRequest('http://localhost/api/billing/update-cost', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': env.INTERNAL_API_SECRET ?? '',
          ...envelope.headers,
        },
        body: JSON.stringify({
          userId: f.id,
          workspaceId: f.workspaceId,
          source: 'copilot',
          model: 'test-model',
          cost,
          idempotencyKey: envelope.billingRequestId,
          ...extra,
        }),
      }),
      {}
    )
}
afterAll(async () => {
  if (grants.length) {
    await db.delete(usageCreditEntry).where(inArray(usageCreditEntry.grantId, grants))
    await db.delete(emailCreditGrant).where(inArray(emailCreditGrant.id, grants))
  }
  if (sponsors.length) {
    await db.delete(auditLog).where(inArray(auditLog.resourceId, sponsors))
    await db.delete(teamSponsorship).where(inArray(teamSponsorship.id, sponsors))
  }
  if (orgs.length) {
    await db.delete(workspace).where(inArray(workspace.organizationId, orgs))
    await db.delete(project).where(inArray(project.organizationId, orgs))
    await db
      .delete(organizationCreditPeriod)
      .where(inArray(organizationCreditPeriod.claimedOrganizationId, orgs))
    await db.delete(organization).where(inArray(organization.id, orgs))
  }
  if (users.length) await db.delete(user).where(inArray(user.id, users))
})

describe('combined sponsored usage and reconciliation', () => {
  it('uses card-free Team allowance and credits, preserving paid costs with identical period bounds', async () => {
    const f = await fixture()
    expect(f.attribution.payerSubscription).toBeNull()
    expect((await checkAttributedUsageLimits(f.attribution)).isExceeded).toBe(false)
    const period = {
      start: new Date(f.attribution.billingPeriod.start),
      end: new Date(f.attribution.billingPeriod.end),
      source: 'sponsorship' as const,
    }
    await recordUsage({
      userId: f.id,
      workspaceId: f.workspaceId,
      billingEntity: { type: 'organization', id: f.orgId },
      billingPeriod: period,
      entries: [
        {
          category: 'model',
          source: 'workflow',
          description: 'Sponsored provider cost',
          cost: 50,
          eventKey: generateId(),
          metadata: { billingPeriodSource: 'stripe' },
        },
      ],
    })
    expect(Number((await state(f)).org.creditBalance)).toBe(490)
    await recordUsage({
      userId: f.id,
      workspaceId: f.workspaceId,
      billingEntity: { type: 'organization', id: f.orgId },
      billingPeriod: { ...period, source: 'stripe' },
      entries: [
        {
          category: 'model',
          source: 'workflow',
          description: 'Ordinary paid period',
          cost: 100,
          eventKey: generateId(),
        },
      ],
    })
    expect(
      await getBillingPeriodUsageCost(
        { type: 'organization', id: f.orgId },
        { ...period, source: 'stripe' }
      )
    ).toBe(100)
    const status = await checkAttributedUsageLimits(f.attribution)
    expect(status.isExceeded).toBe(false)
    expect(status.payerUsage?.currentUsage).toBe(40)
    expect(Number((await state(f)).org.creditBalance)).toBe(490)
    expect(
      await computeBillingPeriodUsageWithWeeklyRefresh({
        billingEntity: { type: 'organization', id: f.orgId },
        billingPeriod: { ...period, source: 'stripe' },
        refreshPeriodStart: period.start,
        refreshPeriodEnd: period.end,
        weeklyRefreshDollars: 10,
        seats: 1,
      })
    ).toEqual({ ledgerUsage: 100, refreshConsumed: 10 })
    await recordUsage({
      userId: f.id,
      workspaceId: f.workspaceId,
      billingEntity: { type: 'organization', id: f.orgId },
      billingPeriod: period,
      entries: [
        {
          category: 'model',
          source: 'workflow',
          description: 'Bounded in-flight overshoot',
          cost: 550,
          eventKey: generateId(),
        },
      ],
    })
    expect((await checkAttributedUsageLimits(f.attribution)).isExceeded).toBe(true)
    const [person] = await db.select({ email: user.email }).from(user).where(eq(user.id, f.id))
    const topup = await issueCreditGrant.execute({
      principal: admin,
      input: {
        issuanceKey: generateId(),
        recipientEmail: person.email,
        amountCents: 50000,
        reason: 'Intentional top-up',
      },
    })
    grants.push(topup.grant.id)
    await claimCreditGrant.execute({
      principal: f.principal,
      input: { grantId: topup.grant.id, organizationId: f.orgId },
    })
    expect((await checkAttributedUsageLimits(f.attribution)).isExceeded).toBe(false)
    expect(Number((await state(f)).org.creditBalance)).toBe(500)
    expect(
      await db.select().from(subscription).where(eq(subscription.referenceId, f.orgId))
    ).toEqual([])
  })

  it('removes immediately after expiry and absorbs late receipts in their original months', async () => {
    const f = await fixture()
    const start = new Date('2026-08-01T00:00:00Z')
    const end = new Date('2026-10-01T00:00:00Z')
    await db
      .update(teamSponsorship)
      .set({ startsAt: start, endsAt: end })
      .where(eq(teamSponsorship.id, f.sponsorshipId))
    f.attribution = await resolveBillingAttribution({
      actorUserId: f.id,
      workspaceId: f.workspaceId,
    })
    const ids = [generateId(), generateId()]
    const times = [new Date('2026-08-03T00:00:00Z'), new Date('2026-09-03T00:00:00Z')]
    const before = await state(f)
    await removeCreditGrant.execute({
      principal: admin,
      input: {
        grantId: f.grantId,
        expectedRevision: before.grant.revision,
        operationId: generateId(),
        action: 'revoke',
        reason: 'Withdraw after accounting',
      },
    })
    expect((await state(f)).grant.status).toBe('revoked')
    const send = callback(f)
    const body = {
      producerCompletions: ids.map((id, i) => ({
        id,
        cost: 50,
        occurredAt: times[i].toISOString(),
      })),
    }
    const result = await send(100, body)
    expect(result.status).toBe(200)
    expect(await result.json()).toMatchObject({ success: true })
    expect((await send(100, body)).status).toBe(200)
    expect(Number((await state(f)).org.creditBalance)).toBe(0)
    const rows = await db.select().from(usageLog).where(eq(usageLog.billingEntityId, f.orgId))
    expect(rows.map((row) => row.billingPeriodStart?.toISOString()).sort()).toEqual([
      '2026-08-01T00:00:00.000Z',
      '2026-09-01T00:00:00.000Z',
    ])
    expect((await checkAttributedUsageLimits(f.attribution)).isExceeded).toBe(true)
    const after = await state(f)
    expect(after.grant.status).toBe('revoked')
    expect(Number(after.grant.spent)).toBe(0)
    expect(Number(after.grant.removed)).toBe(500)
    expect(Number(after.org.creditBalance)).toBe(0)
  })

  it('checks the new sponsored month while retaining the exhausted original-period receipt', async () => {
    const f = await fixture()
    const anchor = new Date('2026-08-01T00:00:00Z')
    await db
      .update(teamSponsorship)
      .set({ startsAt: anchor, endsAt: new Date('2027-01-01T00:00:00Z') })
      .where(eq(teamSponsorship.id, f.sponsorshipId))
    const current = await resolveBillingAttribution({
      actorUserId: f.id,
      workspaceId: f.workspaceId,
    })
    const original = assertBillingAttributionSnapshot({
      ...current,
      billingPeriod: {
        start: anchor.toISOString(),
        end: '2026-09-01T00:00:00.000Z',
        source: 'sponsorship',
      },
    })
    await recordUsage({
      userId: f.id,
      billingEntity: { type: 'organization', id: f.orgId },
      billingPeriod: {
        start: anchor,
        end: new Date('2026-09-01T00:00:00Z'),
        source: 'sponsorship',
      },
      entries: [
        {
          category: 'model',
          source: 'workflow',
          description: 'Previous month',
          occurredAt: new Date('2026-08-03T00:00:00Z'),
          cost: 100,
          eventKey: generateId(),
        },
      ],
    })
    const usage = await checkAttributedUsageLimits(original)
    expect(usage.isExceeded).toBe(false)
    expect(usage.payerUsage).toEqual({ currentUsage: 0, limit: 470 })
    expect(Number((await state(f)).org.creditBalance)).toBe(440)
  })

  it('records zero-cost receipts immutably without registration and refuses changed cost or time', async () => {
    const f = await fixture()
    const send = callback(f)
    const receipt = { id: generateId(), cost: 0, occurredAt: new Date().toISOString() }
    expect((await send(0, { producerCompletions: [receipt] })).status).toBe(200)
    expect((await send(0, { producerCompletions: [receipt] })).status).toBe(200)
    expect((await send(1, { producerCompletions: [{ ...receipt, cost: 1 }] })).status).not.toBe(200)
    expect(
      (
        await send(0, {
          producerCompletions: [
            { ...receipt, occurredAt: new Date(Date.parse(receipt.occurredAt) + 1).toISOString() },
          ],
        })
      ).status
    ).not.toBe(200)
    const rows = await db.select().from(usageLog).where(eq(usageLog.billingEntityId, f.orgId))
    expect(rows).toHaveLength(1)
    expect(Number(rows[0].cost)).toBe(0)
    expect(Number((await state(f)).org.creditBalance)).toBe(500)
  })
})
