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
import { and, eq, inArray, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { issueAdminCredential } from '@/lib/admin/credentials/application'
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
import { POST as dashboardRevokeRoute } from '@/app/api/v1/admin/dashboard/credit-grants/[grantId]/revoke/route'
import { PATCH as dashboardEditRoute } from '@/app/api/v1/admin/dashboard/credit-grants/[grantId]/route'
import { POST as dashboardBulkRoute } from '@/app/api/v1/admin/dashboard/credit-grants/bulk/route'
import { POST as dashboardIssueRoute } from '@/app/api/v1/admin/dashboard/credit-grants/route'

vi.mock('@/lib/core/config/env-flags', () => ({
  ...envFlagsMock,
  isHosted: true,
  isBillingEnabled: true,
}))
vi.mock('@/lib/core/config/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/core/config/env')>()
  return { ...actual, env: { ...actual.env, ADMIN_API_KEY: ROOT_KEY } }
})

const ROOT_KEY = vi.hoisted(() => 'local-integration-root-key-not-a-real-secret')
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
    reason: 'Withdraw unused grant funds',
  }
  return { ...f, grant, input, start, end }
}

describe('email credit grants', () => {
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
  it('accepts a full bulk import whose reasons use the whole multibyte allowance', async () => {
    const rows = Array.from({ length: 100 }, () => ({
      issuanceKey: generateId(),
      recipientEmail: 'bulk-unicode@grant.test',
      amountCents: 100,
      reason: '€'.repeat(2000),
    }))
    const body = JSON.stringify({ rows })
    expect(new TextEncoder().encode(body).byteLength).toBeGreaterThan(256000)
    const response = await dashboardBulkRoute(
      new NextRequest('http://localhost/api/v1/admin/dashboard/credit-grants/bulk', {
        method: 'POST',
        headers: { 'x-admin-key': ROOT_KEY, 'Content-Type': 'application/json' },
        body,
      })
    )
    expect(response.status).toBe(200)
    const result = await response.json()
    for (const row of result.results) if (row.ok) grantIds.push(row.grant.id)
    expect(result.processed).toBe(100)
    expect(result.results.every((row: { ok: boolean }) => row.ok)).toBe(true)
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
    const audit = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.resourceId, grant.id), eq(auditLog.action, 'credit.removed')))
    expect(audit).toHaveLength(1)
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

describe('grant counter precision', () => {
  it('keeps amount = remaining + spent + removed and the org balance exact on float-derived debits', async () => {
    const { email, orgId, principal } = await fixture()
    const { grant } = await issue(email)
    const claimed = await claimCreditGrant.execute({
      principal,
      input: { grantId: grant.id, organizationId: orgId },
    })
    // A cost computed in JS floating point carries 17 significant digits past the decimal point.
    const debit = String(60.000001 - 60)
    await db.transaction((tx) => debitOrganizationCredits(tx, orgId, debit, 'threshold'))
    await removeCreditGrant.execute({
      principal: admin,
      input: {
        grantId: grant.id,
        operationId: generateId(),
        expectedRevision: claimed.grant.revision,
        action: 'revoke',
        reason: 'Withdraw unused grant funds',
      },
    })
    const [row] = await db
      .select({
        conserved: sql<boolean>`${emailCreditGrant.amount} = ${emailCreditGrant.remaining} + ${emailCreditGrant.spent} + ${emailCreditGrant.removed}`,
        spentAll: sql<boolean>`${emailCreditGrant.spent} = ${debit}::numeric`,
        emptied: sql<boolean>`${emailCreditGrant.remaining} = 0`,
      })
      .from(emailCreditGrant)
      .where(eq(emailCreditGrant.id, grant.id))
    expect(row).toEqual({ conserved: true, spentAll: true, emptied: true })
    const [org] = await db
      .select({ exact: sql<boolean>`${organization.creditBalance} = 100` })
      .from(organization)
      .where(eq(organization.id, orgId))
    expect(org.exact).toBe(true)
  })
})

describe('claim eligibility', () => {
  const contract = (orgId: string, selfServe: boolean) => ({
    plan: 'enterprise',
    status: 'active',
    metadata: {
      plan: 'enterprise',
      referenceId: orgId,
      invoiceAmountCents: '1000000',
      usageLimitCredits: '1000000',
      seats: '2',
      ...(selfServe ? { selfServe: 'true', seatPriceCents: '5000' } : {}),
    },
  })

  it.each([
    ['a hard-capped Enterprise contract', (orgId: string) => contract(orgId, false)],
    ['a trialing Team plan', () => ({ plan: 'team_6000', status: 'trialing' })],
  ])('refuses %s, whose settlement never debits grants', async (_label, plan) => {
    const { email, orgId, principal } = await fixture()
    await db.update(subscription).set(plan(orgId)).where(eq(subscription.referenceId, orgId))
    const { grant } = await issue(email)
    await expect(
      claimCreditGrant.execute({ principal, input: { grantId: grant.id, organizationId: orgId } })
    ).rejects.toThrow('bills usage overage')
    const [org] = await db.select().from(organization).where(eq(organization.id, orgId))
    expect(org).toMatchObject({ creditBalance: '100', orgUsageLimit: '160' })
    expect((await read(grant.id, orgId)).grant.status).toBe('pending')
  })

  it.each([
    ['an active Team plan', () => ({})],
    ['a self-serve Enterprise contract', (orgId: string) => contract(orgId, true)],
  ])('claims into %s and raises its limit by the award', async (_label, plan) => {
    const { email, orgId, principal } = await fixture()
    const terms = plan(orgId)
    if (Object.keys(terms).length)
      await db.update(subscription).set(terms).where(eq(subscription.referenceId, orgId))
    const { grant } = await issue(email)
    await claimCreditGrant.execute({
      principal,
      input: { grantId: grant.id, organizationId: orgId },
    })
    const [org] = await db.select().from(organization).where(eq(organization.id, orgId))
    expect(Number(org.creditBalance)).toBe(600)
    expect(Number(org.orgUsageLimit)).toBeGreaterThanOrEqual(660)
  })
})

describe('grant audit attribution', () => {
  async function auditRows(grantId: string) {
    return db
      .select()
      .from(auditLog)
      .where(eq(auditLog.resourceId, grantId))
      .orderBy(auditLog.createdAt)
  }

  it('names the dashboard operator on issue, edit and revoke audit rows', async () => {
    const operatorId = generateId()
    userIds.push(operatorId)
    const operatorEmail = `${operatorId}@operator.test`
    await db.insert(user).values({
      id: operatorId,
      name: 'Grant operator',
      email: operatorEmail,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const headers = {
      'x-admin-key': ROOT_KEY,
      'x-admin-email': operatorEmail.toUpperCase(),
      'Content-Type': 'application/json',
    }
    const issued = await dashboardIssueRoute(
      new NextRequest('http://localhost/api/v1/admin/dashboard/credit-grants', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          issuanceKey: generateId(),
          recipientEmail: 'dashboard-recipient@grant.test',
          amountCents: 50000,
          reason: 'Hackathon winner',
        }),
      })
    )
    expect(issued.status).toBe(200)
    const { grant } = await issued.json()
    grantIds.push(grant.id)
    const edited = await dashboardEditRoute(
      new NextRequest(`http://localhost/api/v1/admin/dashboard/credit-grants/${grant.id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          operationId: generateId(),
          expectedRevision: 1,
          recipientEmail: grant.recipientEmail,
          amountCents: 40000,
        }),
      }),
      { params: Promise.resolve({ grantId: grant.id }) }
    )
    expect(edited.status).toBe(200)
    const revoked = await dashboardRevokeRoute(
      new NextRequest(`http://localhost/api/v1/admin/dashboard/credit-grants/${grant.id}/revoke`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          operationId: generateId(),
          expectedRevision: 2,
          action: 'revoke',
          reason: null,
        }),
      }),
      { params: Promise.resolve({ grantId: grant.id }) }
    )
    expect(revoked.status).toBe(200)
    const rows = await auditRows(grant.id)
    expect(rows.map((row) => row.action).sort()).toEqual([
      'credit.issued',
      'credit.removed',
      'credit.updated',
    ])
    for (const row of rows)
      expect(row).toMatchObject({
        actorId: operatorId,
        actorName: 'Grant operator',
        actorEmail: operatorEmail,
      })
  })

  it('names a service key as the actor on both routes and ignores an asserted email', async () => {
    const credential = await issueAdminCredential.execute({
      principal: admin,
      input: { name: 'Grant audit agent', access: 'write', expiresInDays: 1 },
    })
    credentialIds.push(credential.credential.id)
    for (const [route, path] of [
      [dashboardIssueRoute, 'dashboard/credit-grants'],
      [issueRoute, 'credit-grants'],
    ] as const) {
      const issued = await route(
        new NextRequest(`http://localhost/api/v1/admin/${path}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${credential.secret}`,
            'x-admin-email': 'spoofed-cfo@sim.test',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            issuanceKey: generateId(),
            recipientEmail: 'service-recipient@grant.test',
            amountCents: 1000,
          }),
        })
      )
      expect(issued.status).toBe(200)
      const { grant } = await issued.json()
      grantIds.push(grant.id)
      const [row] = await auditRows(grant.id)
      expect(row).toMatchObject({
        action: 'credit.issued',
        actorId: null,
        actorName: `Admin service credential ${credential.credential.id}`,
        actorEmail: null,
      })
    }
  })
})
