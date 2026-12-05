import type { AdminPrincipal, SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  auditLog,
  emailCreditGrant,
  member,
  organization,
  project,
  subscription,
  teamSponsorship,
  usageCreditEntry,
  user,
  workspace,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { issueCreditGrant } from '@/lib/billing/grants/application/use-cases'
import { ensureUserInOrganizationTx } from '@/lib/billing/organizations/membership'
import {
  extendSponsorship,
  issueSponsorship,
  setupSponsorship,
} from '@/lib/billing/sponsorships/application'
import { acceptInvitation } from '@/lib/invitations/core'
import { createPendingInvitation } from '@/lib/invitations/send'
import { POST as issueRoute } from '@/app/api/v1/admin/sponsorships/route'

vi.hoisted(() => {
  process.env.BILLING_ENABLED = 'true'
  process.env.ADMIN_API_KEY = 'sponsorship-fixture-key-not-a-real-secret'
})

const operator: AdminPrincipal = {
  kind: 'admin',
  credential: { kind: 'environment', humanEmail: 'operator@example.test' },
  access: 'write',
}
const users: string[] = []
const awards: string[] = []
const orgs: string[] = []
const workspaces: string[] = []
const projects: string[] = []
async function fixture() {
  const id = generateId()
  users.push(id)
  const email = `${id}@example.test`
  await db.insert(user).values({
    id,
    email,
    name: 'Sponsorship fixture',
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  const principal: SessionPrincipal = { kind: 'session', userId: id, sessionId: generateId() }
  return { id, email, principal }
}
async function issue(email: string) {
  const input = {
    recipientEmail: email,
    issuanceKey: generateId(),
    tier: 'team_6000',
    durationSeconds: 123456,
    seatCap: 4,
    reason: 'Configured fixture',
  }
  const result = await issueSponsorship.execute({ principal: operator, input })
  awards.push(result.sponsorshipId)
  return { result, input }
}
async function setup(principal: SessionPrincipal, sponsorshipId: string) {
  const result = await setupSponsorship.execute({
    principal,
    input: { sponsorshipId, organizationName: 'Sponsored fixture', workspaceName: 'Fresh fixture' },
  })
  if (result.organizationId && !orgs.includes(result.organizationId))
    orgs.push(result.organizationId)
  if (result.workspaceId && !workspaces.includes(result.workspaceId))
    workspaces.push(result.workspaceId)
  return result
}
afterAll(async () => {
  if (awards.length) {
    await db.delete(auditLog).where(inArray(auditLog.resourceId, awards))
    await db.delete(teamSponsorship).where(inArray(teamSponsorship.id, awards))
  }
  if (workspaces.length) await db.delete(workspace).where(inArray(workspace.id, workspaces))
  if (orgs.length) {
    await db.delete(project).where(inArray(project.organizationId, orgs))
    await db.delete(organization).where(inArray(organization.id, orgs))
  }
  if (projects.length) await db.delete(project).where(inArray(project.id, projects))
  if (users.length) {
    await db.delete(subscription).where(inArray(subscription.referenceId, users))
    await db.delete(user).where(inArray(user.id, users))
  }
})

describe('sponsorship foundation against PostgreSQL', () => {
  it('replays issuance and rejects changing its immutable terms', async () => {
    const person = await fixture()
    const { input, result } = await issue(person.email)
    expect(await issueSponsorship.execute({ principal: operator, input })).toEqual(result)
    await expect(
      issueSponsorship.execute({ principal: operator, input: { ...input, seatCap: 5 } })
    ).rejects.toMatchObject({ code: 'conflict' })
  })
  it.each([
    { interval: 'month', status: 'active' },
    { interval: 'year', status: 'active' },
    { interval: 'month', status: 'trialing' },
  ])(
    'preserves personal $interval $status billing and workspace under racing setup retries',
    async ({ interval, status }) => {
      const person = await fixture()
      const planId = generateId()
      await db.insert(subscription).values({
        id: planId,
        referenceId: person.id,
        plan: 'pro_6000',
        status,
        billingInterval: interval,
        cancelAtPeriodEnd: false,
        periodStart: new Date('2026-01-01Z'),
        periodEnd: new Date('2027-01-01Z'),
      })
      const [before] = await db.select().from(subscription).where(eq(subscription.id, planId))
      const projectId = generateId()
      projects.push(projectId)
      await db
        .insert(project)
        .values({ id: projectId, name: 'Personal project', ownerId: person.id })
      const workspaceId = generateId()
      workspaces.push(workspaceId)
      await db.insert(workspace).values({
        id: workspaceId,
        name: 'Personal',
        ownerId: person.id,
        billedAccountUserId: person.id,
        workspaceMode: 'personal',
        createdAt: new Date(),
        updatedAt: new Date(),
        projectId,
      })
      const [oldWorkspace] = await db.select().from(workspace).where(eq(workspace.id, workspaceId))
      const { result: issued } = await issue(person.email)
      const [first, second] = await Promise.all([
        setup(person.principal, issued.sponsorshipId),
        setup(person.principal, issued.sponsorshipId),
      ])
      expect(first).toEqual(second)
      expect(first.workspaceId).not.toBe(workspaceId)
      const [after] = await db.select().from(subscription).where(eq(subscription.id, planId))
      expect(after).toEqual(before)
      expect((await db.select().from(workspace).where(eq(workspace.id, workspaceId)))[0]).toEqual(
        oldWorkspace
      )
      const [award] = await db
        .select()
        .from(teamSponsorship)
        .where(eq(teamSponsorship.id, issued.sponsorshipId))
      expect(Number(award.endsAt) - Number(award.startsAt)).toBe(123456000)
      expect(award.seatCap).toBe(4)
      expect(await db.select().from(member).where(eq(member.userId, person.id))).toHaveLength(1)
      expect(
        await db
          .select()
          .from(subscription)
          .where(eq(subscription.referenceId, first.organizationId ?? ''))
      ).toHaveLength(0)
    }
  )
  it('rolls back claim and org creation when fresh workspace creation fails', async () => {
    const person = await fixture()
    const { result } = await issue(person.email)
    const rejectedName = generateId()
    await db.execute(
      sql.raw(
        `CREATE FUNCTION test_sponsorship_workspace_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.name = '${rejectedName}' THEN RAISE EXCEPTION 'fixture workspace failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER test_sponsorship_workspace_failure BEFORE INSERT ON workspace FOR EACH ROW EXECUTE FUNCTION test_sponsorship_workspace_failure()`
      )
    )
    try {
      await expect(
        setupSponsorship.execute({
          principal: person.principal,
          input: {
            sponsorshipId: result.sponsorshipId,
            organizationName: 'Rollback fixture',
            workspaceName: rejectedName,
          },
        })
      ).rejects.toThrow()
      const [award] = await db
        .select()
        .from(teamSponsorship)
        .where(eq(teamSponsorship.id, result.sponsorshipId))
      expect(award.status).toBe('offered')
      expect(award.organizationId).toBeNull()
      expect(await db.select().from(member).where(eq(member.userId, person.id))).toHaveLength(0)
      expect(
        await db.select().from(organization).where(eq(organization.name, 'Rollback fixture'))
      ).toHaveLength(0)
    } finally {
      await db.execute(
        sql.raw(
          'DROP TRIGGER test_sponsorship_workspace_failure ON workspace; DROP FUNCTION test_sponsorship_workspace_failure()'
        )
      )
    }
  })
  it('refuses an existing member without consuming the award or moving membership', async () => {
    const person = await fixture()
    const orgId = generateId()
    orgs.push(orgId)
    await db.insert(organization).values({ id: orgId, name: 'Existing', slug: orgId })
    await db
      .insert(member)
      .values({ id: generateId(), userId: person.id, organizationId: orgId, role: 'owner' })
    const { result } = await issue(person.email)
    await expect(setup(person.principal, result.sponsorshipId)).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(
      (
        await db.select().from(teamSponsorship).where(eq(teamSponsorship.id, result.sponsorshipId))
      )[0].status
    ).toBe('offered')
    expect(
      (await db.select().from(member).where(eq(member.userId, person.id)))[0].organizationId
    ).toBe(orgId)
  })
  it('extends with a revision guard without resetting the allowance anchor or seat terms', async () => {
    const person = await fixture()
    const { result: issued } = await issue(person.email)
    const claimed = await setup(person.principal, issued.sponsorshipId)
    const [before] = await db
      .select()
      .from(teamSponsorship)
      .where(eq(teamSponsorship.id, issued.sponsorshipId))
    const endsAt = new Date(Number(before.endsAt) + 86400000).toISOString()
    const input = {
      sponsorshipId: issued.sponsorshipId,
      expectedRevision: claimed.revision,
      operationId: generateId(),
      endsAt,
    }
    await db.insert(subscription).values({
      id: generateId(),
      referenceId: claimed.organizationId ?? '',
      plan: 'team_6000',
      status: 'canceled',
    })
    const result = await extendSponsorship.execute({ principal: operator, input })
    expect(await extendSponsorship.execute({ principal: operator, input })).toEqual(result)
    await expect(
      extendSponsorship.execute({
        principal: operator,
        input: { ...input, operationId: generateId() },
      })
    ).rejects.toMatchObject({ code: 'conflict' })
    const [after] = await db
      .select()
      .from(teamSponsorship)
      .where(eq(teamSponsorship.id, issued.sponsorshipId))
    expect(after.startsAt).toEqual(before.startsAt)
    expect(after.endsAt?.toISOString()).toBe(endsAt)
    expect(after.tier).toBe(before.tier)
    expect(after.seatCap).toBe(before.seatCap)
    expect(after.durationSeconds).toBe(before.durationSeconds)
    await db.insert(subscription).values({
      id: generateId(),
      referenceId: claimed.organizationId ?? '',
      plan: 'team_6000',
      status: 'active',
    })
    try {
      await expect(
        extendSponsorship.execute({
          principal: operator,
          input: {
            ...input,
            operationId: generateId(),
            expectedRevision: result.revision,
            endsAt: new Date(Number(after.endsAt) + 86400000).toISOString(),
          },
        })
      ).rejects.toMatchObject({ code: 'conflict' })
    } finally {
      await db
        .delete(subscription)
        .where(eq(subscription.referenceId, claimed.organizationId ?? ''))
    }
  })
  it('conceals another recipient award and denies non-session claim', async () => {
    const owner = await fixture()
    const stranger = await fixture()
    const { result } = await issue(owner.email)
    await expect(setup(stranger.principal, result.sponsorshipId)).rejects.toMatchObject({
      code: 'not_found',
    })
    await expect(
      setupSponsorship.execute({
        principal: operator,
        input: { sponsorshipId: result.sponsorshipId, organizationName: 'No', workspaceName: 'No' },
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
  })
})

describe('sponsored membership and optional usage credit', () => {
  it('claims an optional usage grant atomically with fresh setup', async () => {
    const person = await fixture()
    const { result: award } = await issue(person.email)
    const { grant } = await issueCreditGrant.execute({
      principal: operator,
      input: {
        recipientEmail: person.email,
        issuanceKey: generateId(),
        amountCents: 5000,
        reason: 'Fixture grant',
      },
    })
    try {
      const result = await setupSponsorship.execute({
        principal: person.principal,
        input: {
          sponsorshipId: award.sponsorshipId,
          organizationName: 'Credit fixture',
          workspaceName: 'Credit fixture',
          grantId: grant.id,
        },
      })
      orgs.push(result.organizationId!)
      workspaces.push(result.workspaceId!)
      expect(
        (await db.select().from(emailCreditGrant).where(eq(emailCreditGrant.id, grant.id)))[0]
      ).toMatchObject({ organizationId: result.organizationId, status: 'claimed', remaining: '50' })
      expect(
        Number(
          (
            await db.select().from(organization).where(eq(organization.id, result.organizationId!))
          )[0].creditBalance
        )
      ).toBe(50)
    } finally {
      await db.delete(usageCreditEntry).where(eq(usageCreditEntry.grantId, grant.id))
      await db.delete(emailCreditGrant).where(eq(emailCreditGrant.id, grant.id))
    }
  })
  it('serializes the last sponsored seat even when callers skip ordinary billing seat checks', async () => {
    const owner = await fixture()
    const { result: award } = await issue(owner.email)
    const org = await setup(owner.principal, award.sponsorshipId)
    await db
      .update(teamSponsorship)
      .set({ seatCap: 2 })
      .where(eq(teamSponsorship.id, award.sponsorshipId))
    const a = await fixture()
    const b = await fixture()
    const results = await Promise.all(
      [a, b].map((person) =>
        db.transaction((tx) =>
          ensureUserInOrganizationTx(tx, {
            userId: person.id,
            organizationId: org.organizationId!,
            role: 'member',
            skipSeatValidation: true,
          })
        )
      )
    )
    expect(results.filter((result) => result.success)).toHaveLength(1)
    expect(
      await db.select().from(member).where(eq(member.organizationId, org.organizationId!))
    ).toHaveLength(2)
  })
  it('accepts an organization invitation without cancelling personal Pro or moving its workspace', async () => {
    const owner = await fixture()
    const invitee = await fixture()
    const { result: award } = await issue(owner.email)
    const org = await setup(owner.principal, award.sponsorshipId)
    const subscriptionId = generateId()
    await db.insert(subscription).values({
      id: subscriptionId,
      referenceId: invitee.id,
      plan: 'pro_6000',
      status: 'active',
      billingInterval: 'year',
      cancelAtPeriodEnd: false,
      periodStart: new Date('2026-01-01Z'),
      periodEnd: new Date('2027-01-01Z'),
    })
    const projectId = generateId()
    projects.push(projectId)
    await db
      .insert(project)
      .values({ id: projectId, name: 'Invitee personal', ownerId: invitee.id })
    const workspaceId = generateId()
    workspaces.push(workspaceId)
    await db.insert(workspace).values({
      id: workspaceId,
      projectId,
      ownerId: invitee.id,
      billedAccountUserId: invitee.id,
      workspaceMode: 'personal',
      name: 'Invitee personal',
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const [beforeSubscription] = await db
      .select()
      .from(subscription)
      .where(eq(subscription.id, subscriptionId))
    const [beforeWorkspace] = await db.select().from(workspace).where(eq(workspace.id, workspaceId))
    const invitation = await createPendingInvitation({
      kind: 'organization',
      organizationId: org.organizationId,
      inviterId: owner.id,
      email: invitee.email,
      role: 'member',
      membershipIntent: 'internal',
      grants: [],
    })
    const result = await acceptInvitation({
      userId: invitee.id,
      userEmail: invitee.email,
      invitationId: invitation.invitationId,
      token: invitation.token,
      disclosedWorkspaceIds: [],
      disclosedOutcome: 'will-join',
    })
    expect(result.success).toBe(true)
    expect(
      (await db.select().from(subscription).where(eq(subscription.id, subscriptionId)))[0]
    ).toEqual(beforeSubscription)
    expect((await db.select().from(workspace).where(eq(workspace.id, workspaceId)))[0]).toEqual(
      beforeWorkspace
    )
  })
})

describe('sponsorship route and claim rollback', () => {
  it('issues through the real Admin HTTP adapter and refuses unauthenticated calls', async () => {
    const person = await fixture()
    const input = {
      issuanceKey: generateId(),
      recipientEmail: person.email,
      tier: 'team_6000',
      durationSeconds: 86400,
      seatCap: 2,
      reason: 'HTTP fixture',
    }
    const request = (authorized: boolean) =>
      new NextRequest('http://localhost:3000/api/v1/admin/sponsorships', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(authorized ? { 'x-admin-key': 'sponsorship-fixture-key-not-a-real-secret' } : {}),
        },
        body: JSON.stringify(input),
      })
    expect((await issueRoute(request(false))).status).toBe(401)
    const response = await issueRoute(request(true))
    expect(response.status).toBe(200)
    const result = await response.json()
    expect(result).toHaveProperty('sponsorshipId')
    awards.push(result.sponsorshipId)
    expect(response.headers.get('cache-control')).toContain('no-store')
  })
  it('rolls back fresh organization and sponsorship when optional grant belongs to someone else', async () => {
    const owner = await fixture()
    const other = await fixture()
    const { result: award } = await issue(owner.email)
    const { grant } = await issueCreditGrant.execute({
      principal: operator,
      input: {
        recipientEmail: other.email,
        issuanceKey: generateId(),
        amountCents: 5000,
        reason: 'Wrong recipient fixture',
      },
    })
    try {
      await expect(
        setupSponsorship.execute({
          principal: owner.principal,
          input: {
            sponsorshipId: award.sponsorshipId,
            organizationName: 'Atomic failure',
            workspaceName: 'Atomic failure',
            grantId: grant.id,
          },
        })
      ).rejects.toMatchObject({ code: 'not_found' })
      expect(
        (
          await db.select().from(teamSponsorship).where(eq(teamSponsorship.id, award.sponsorshipId))
        )[0]
      ).toMatchObject({ status: 'offered', organizationId: null })
      expect(await db.select().from(member).where(eq(member.userId, owner.id))).toHaveLength(0)
      expect(
        (await db.select().from(emailCreditGrant).where(eq(emailCreditGrant.id, grant.id)))[0]
      ).toMatchObject({ status: 'pending', organizationId: null })
    } finally {
      await db.delete(usageCreditEntry).where(eq(usageCreditEntry.grantId, grant.id))
      await db.delete(emailCreditGrant).where(eq(emailCreditGrant.id, grant.id))
    }
  })
})
