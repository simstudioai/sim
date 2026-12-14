/**
 * What the Free plan and the trial edges do against real PostgreSQL: web search and Mothership's
 * fal media generation are held to paid payers like every hosted tool. Fal is also withheld during
 * a trial, in Mothership and in the workflow fal tools, while other hosted keys admit one. A
 * schedule a free payer's run cannot serve turns off at once, the trial-ending reminder goes out
 * once per trial, and only an account's own trial can be ended early (Stripe, mail and fal stubbed
 * at their clients).
 */
import { db } from '@sim/db'
import {
  permissions,
  subscription,
  user,
  userStats,
  workflowSchedule,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import Stripe from 'stripe'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { endProTrial } from '@/lib/billing/application/pro-trial'
import { HostedKeyRequiresPaidPlanError } from '@/lib/billing/core/hosted-key-access'
import {
  handleTrialWillEnd,
  type TrialEndingSubscription,
} from '@/lib/billing/webhooks/plan-notices'
import { handleSubscriptionDeleted } from '@/lib/billing/webhooks/subscription'
import { executeSearchTool } from '@/lib/internal/search/execute-tool'
import type { ServerToolContext } from '@/lib/mothership/tools/server/base-tool'
import { generateAudioServerTool } from '@/lib/mothership/tools/server/media/generate-audio'
import { generateVideoServerTool } from '@/lib/mothership/tools/server/media/generate-video'
import { applyScheduleRunFailureUpdate } from '@/background/schedule-execution'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import { executeTool } from '@/tools'
import { MAX_CONSECUTIVE_FAILURES } from '@/triggers/constants'

const {
  stripeStub,
  mockSendEmail,
  mockNotifyScheduleAutoDisabled,
  mockGenerateFalAudio,
  mockGenerateFalVideo,
} = vi.hoisted(() => ({
  stripeStub: {
    subscriptions: { update: vi.fn(), retrieve: vi.fn() },
    invoices: { createPreview: vi.fn() },
  },
  mockSendEmail: vi.fn(),
  mockNotifyScheduleAutoDisabled: vi.fn(),
  mockGenerateFalAudio: vi.fn(),
  mockGenerateFalVideo: vi.fn(),
}))

vi.mock('@/lib/core/config/env-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/config/env-flags')>()),
  isHosted: true,
  isBillingEnabled: true,
}))

vi.mock('@/lib/billing/stripe-client', () => ({
  requireStripeClient: () => stripeStub,
  getStripeClient: () => stripeStub,
}))

vi.mock('@/lib/messaging/email/mailer', () => ({ sendEmail: mockSendEmail }))

vi.mock('@/lib/workflows/schedules/disable-notifications', () => ({
  notifyScheduleAutoDisabled: mockNotifyScheduleAutoDisabled,
}))

vi.mock('@/lib/media/falai-audio', () => ({ generateFalAudio: mockGenerateFalAudio }))
vi.mock('@/lib/media/falai-video', () => ({ generateFalVideo: mockGenerateFalVideo }))

const PRO_PLAN = 'pro_6000'
const DAY_MS = 86_400_000

const userIds: string[] = []
const workspaceIds: string[] = []
const scheduleIds: string[] = []

async function createUser(): Promise<string> {
  const id = `free-plan-user-${generateId()}`
  const now = new Date()
  await db.insert(user).values({
    id,
    name: 'Free Plan Test',
    email: `${id}@free-plan.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(userStats).values({ id: generateId(), userId: id })
  userIds.push(id)
  return id
}

async function createWorkspace(ownerId: string): Promise<string> {
  const id = generateId()
  await insertWorkspaceFixture(db, {
    id,
    ownerId,
    billedAccountUserId: ownerId,
    name: 'Free plan workspace',
  })
  await db.insert(permissions).values({
    id: generateId(),
    userId: ownerId,
    entityType: 'workspace',
    entityId: id,
    permissionType: 'admin',
  })
  workspaceIds.push(id)
  return id
}

async function addSubscription(
  referenceId: string,
  status: string,
  options: { cancelAtPeriodEnd?: boolean } = {}
) {
  const stripeSubscriptionId = `sub_${generateId()}`
  const now = Date.now()
  await db.insert(subscription).values({
    id: generateId(),
    plan: PRO_PLAN,
    referenceId,
    status,
    stripeSubscriptionId,
    periodStart: new Date(now - DAY_MS),
    periodEnd: new Date(now + 13 * DAY_MS),
    trialStart: status === 'trialing' ? new Date(now - DAY_MS) : null,
    trialEnd: status === 'trialing' ? new Date(now + 13 * DAY_MS) : null,
    cancelAtPeriodEnd: options.cancelAtPeriodEnd ?? false,
  })
  return stripeSubscriptionId
}

function search(userId: string, workspaceId: string) {
  return executeSearchTool({
    toolId: 'search_tool',
    input: { query: 'sim workflows' },
    headers: new Headers(),
    context: { workflowId: 'workflow-under-test', workspaceId, userId },
    requestId: generateId(),
  })
}

/** The subscriptions as Stripe holds them now, which the reminder reads back. */
const liveSubscriptions = new Map<string, TrialEndingSubscription>()

/** A `trial_will_end` payload, which Stripe also holds as the live subscription. */
function trialWillEnd(stripeSubscriptionId: string, status = 'trialing'): TrialEndingSubscription {
  const subscription = {
    id: stripeSubscriptionId,
    status,
    trial_end: Math.floor((Date.now() + 3 * DAY_MS) / 1000),
    items: {
      data: [{ quantity: 1, price: { unit_amount: 2500, recurring: { interval: 'month' } } }],
    },
  }
  liveSubscriptions.set(stripeSubscriptionId, subscription)
  return subscription
}

async function addClaimedSchedule(failedCount = 0) {
  const id = generateId()
  const claimedAt = new Date()
  await db.insert(workflowSchedule).values({
    id,
    triggerType: 'schedule',
    cronExpression: '*/5 * * * *',
    status: 'active',
    failedCount,
    lastQueuedAt: claimedAt,
    nextRunAt: claimedAt,
  })
  scheduleIds.push(id)
  return { id, claimedAt }
}

async function readSchedule(id: string) {
  const [row] = await db
    .select({
      status: workflowSchedule.status,
      failedCount: workflowSchedule.failedCount,
      disabledReason: workflowSchedule.disabledReason,
    })
    .from(workflowSchedule)
    .where(eq(workflowSchedule.id, id))
  return row
}

beforeEach(() => {
  stripeStub.subscriptions.update.mockReset()
  stripeStub.subscriptions.update.mockResolvedValue({})
  mockSendEmail.mockReset()
  mockSendEmail.mockResolvedValue({ success: true })
  stripeStub.invoices.createPreview.mockReset()
  stripeStub.invoices.createPreview.mockResolvedValue({ amount_due: 2500 })
  stripeStub.subscriptions.retrieve.mockReset()
  stripeStub.subscriptions.retrieve.mockImplementation(async (id: string) =>
    liveSubscriptions.get(id)
  )
  mockNotifyScheduleAutoDisabled.mockReset()
  mockGenerateFalAudio.mockReset().mockRejectedValue(new Error('fal reached'))
  mockGenerateFalVideo.mockReset().mockRejectedValue(new Error('fal reached'))
})

afterAll(async () => {
  if (scheduleIds.length > 0) {
    await db.delete(workflowSchedule).where(inArray(workflowSchedule.id, scheduleIds))
  }
  if (workspaceIds.length > 0) {
    await db.delete(permissions).where(inArray(permissions.entityId, workspaceIds))
    await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
  }
  if (userIds.length > 0) {
    await db.delete(subscription).where(inArray(subscription.referenceId, userIds))
    await db.delete(user).where(inArray(user.id, userIds))
  }
})

describe('web search', () => {
  it('refuses a free payer with the paid-plan 402', async () => {
    const userId = await createUser()
    const workspaceId = await createWorkspace(userId)

    const response = await search(userId, workspaceId)

    expect(response.status).toBe(402)
    const { error } = await response.json()
    expect(error).toBe(new HostedKeyRequiresPaidPlanError('Web Search', { byok: false }).message)
    // Search has no BYOK option, so the refusal must not offer one.
    expect(error).not.toContain('BYOK')
  })

  it('lets a paid payer through to the search provider', async () => {
    const userId = await createUser()
    const workspaceId = await createWorkspace(userId)
    await addSubscription(userId, 'active')

    const response = await search(userId, workspaceId)

    // Past the plan gate, the request reaches the provider step, which has no key under test.
    expect(response.status).toBe(503)
    expect((await response.json()).error).toBe('Search service not configured')
  })

  it('lets a trialing payer through, since only fal withholds its key during a trial', async () => {
    const userId = await createUser()
    const workspaceId = await createWorkspace(userId)
    await addSubscription(userId, 'trialing')

    const response = await search(userId, workspaceId)

    expect(response.status).toBe(503)
  })
})

describe("the workflow Fal.ai video tool on Sim's key", () => {
  it('refuses a trialing payer before drawing a key', async () => {
    const userId = await createUser()
    const workspaceId = await createWorkspace(userId)
    await addSubscription(userId, 'trialing')

    const result = await executeTool('video_falai', {
      provider: 'falai',
      model: 'veo-3.1',
      prompt: 'a lighthouse at dusk',
      _context: { workspaceId, userId, workflowId: 'workflow-under-test' },
    })

    expect(result.success).toBe(false)
    expect(result.error).toContain(
      new HostedKeyRequiresPaidPlanError('Fal.ai Video Generation', { refuseTrials: true }).message
    )
  })
})

/** The context the Copilot pipeline builds for a tool call in the payer's workspace. */
function copilotContext(userId: string, workspaceId: string): ServerToolContext {
  return {
    userId,
    workspaceId,
    toolCallId: generateId(),
    copilotToolExecution: true,
    resolvedSecretTraceRegistry: new ResolvedSecretTraceRegistry([]),
  }
}

const MEDIA_TOOLS = [
  {
    name: 'video',
    tool: generateVideoServerTool,
    fal: mockGenerateFalVideo,
    subject: 'Video generation',
  },
  {
    name: 'audio',
    tool: generateAudioServerTool,
    fal: mockGenerateFalAudio,
    subject: 'Audio generation',
  },
] as const

describe.each(MEDIA_TOOLS)(
  "Mothership $name generation on Sim's fal key",
  ({ tool, fal, subject }) => {
    it('refuses a free payer before reaching fal', async () => {
      const userId = await createUser()
      const workspaceId = await createWorkspace(userId)

      const result = await tool.execute(
        { prompt: 'a lighthouse at dusk' },
        copilotContext(userId, workspaceId)
      )

      expect(result).toEqual({
        success: false,
        message: new HostedKeyRequiresPaidPlanError(subject, { byok: false, refuseTrials: true })
          .message,
      })
      expect(fal).not.toHaveBeenCalled()
    })

    it('refuses a trialing payer before reaching fal', async () => {
      const userId = await createUser()
      const workspaceId = await createWorkspace(userId)
      await addSubscription(userId, 'trialing')

      const result = await tool.execute(
        { prompt: 'a lighthouse at dusk' },
        copilotContext(userId, workspaceId)
      )

      expect(result).toEqual({
        success: false,
        message: new HostedKeyRequiresPaidPlanError(subject, { byok: false, refuseTrials: true })
          .message,
      })
      expect(fal).not.toHaveBeenCalled()
    })

    it('lets a paid payer through to fal', async () => {
      const userId = await createUser()
      const workspaceId = await createWorkspace(userId)
      await addSubscription(userId, 'active')

      await tool.execute({ prompt: 'a lighthouse at dusk' }, copilotContext(userId, workspaceId))

      expect(fal).toHaveBeenCalledOnce()
    })
  }
)

describe('applyScheduleRunFailureUpdate', () => {
  it("disables a schedule at once when the run was refused Sim's hosted key", async () => {
    const schedule = await addClaimedSchedule()

    const result = await applyScheduleRunFailureUpdate({
      scheduleId: schedule.id,
      now: new Date(),
      nextRunAt: new Date(Date.now() + 300_000),
      expectedLastQueuedAt: schedule.claimedAt,
      requestId: generateId(),
      context: 'test',
      failureMessage: `Agent 1: ${new HostedKeyRequiresPaidPlanError('claude-sonnet-5-5').message}`,
    })

    expect(result.disabled).toBe(true)
    expect(await readSchedule(schedule.id)).toMatchObject({
      status: 'disabled',
      disabledReason: 'paid_plan_required',
    })
    expect(mockNotifyScheduleAutoDisabled).toHaveBeenCalledWith(
      expect.objectContaining({ scheduleId: schedule.id, reason: 'paid_plan_required' })
    )
  })

  it('keeps counting any other failure toward the consecutive-failure limit', async () => {
    const schedule = await addClaimedSchedule()

    const result = await applyScheduleRunFailureUpdate({
      scheduleId: schedule.id,
      now: new Date(),
      nextRunAt: new Date(Date.now() + 300_000),
      expectedLastQueuedAt: schedule.claimedAt,
      requestId: generateId(),
      context: 'test',
      failureMessage: 'Request timed out',
    })

    expect(result.disabled).toBe(false)
    expect(await readSchedule(schedule.id)).toEqual({
      status: 'active',
      failedCount: 1,
      disabledReason: null,
    })
    expect(mockNotifyScheduleAutoDisabled).not.toHaveBeenCalled()
  })

  it('records the consecutive-failure reason on the failure that reaches the limit', async () => {
    const schedule = await addClaimedSchedule(MAX_CONSECUTIVE_FAILURES - 1)

    const result = await applyScheduleRunFailureUpdate({
      scheduleId: schedule.id,
      now: new Date(),
      nextRunAt: new Date(Date.now() + 300_000),
      expectedLastQueuedAt: schedule.claimedAt,
      requestId: generateId(),
      context: 'test',
      failureMessage: 'Request timed out',
    })

    expect(result.disabled).toBe(true)
    expect(await readSchedule(schedule.id)).toEqual({
      status: 'disabled',
      failedCount: MAX_CONSECUTIVE_FAILURES,
      disabledReason: 'consecutive_failures',
    })
    expect(mockNotifyScheduleAutoDisabled).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ scheduleId: schedule.id, reason: 'consecutive_failures' })
    )
  })
})

describe('handleTrialWillEnd', () => {
  it('emails the trial reminder once however often Stripe redelivers it', async () => {
    const userId = await createUser()
    const stripeSubscriptionId = await addSubscription(userId, 'trialing')
    const redelivered = trialWillEnd(stripeSubscriptionId)

    await handleTrialWillEnd(redelivered)
    await handleTrialWillEnd(redelivered)

    expect(mockSendEmail).toHaveBeenCalledTimes(1)
    expect(mockSendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: `${userId}@free-plan.test` })
    )
  })

  it('quotes the discounted charge from the invoice preview', async () => {
    const userId = await createUser()
    const stripeSubscriptionId = await addSubscription(userId, 'trialing')
    stripeStub.invoices.createPreview.mockResolvedValue({ amount_due: 1250 })

    await handleTrialWillEnd(trialWillEnd(stripeSubscriptionId))

    expect(mockSendEmail.mock.calls[0]?.[0].html).toContain('$12.50/month')
  })

  it('retries a reminder whose email failed to send', async () => {
    const userId = await createUser()
    const stripeSubscriptionId = await addSubscription(userId, 'trialing')
    const event = trialWillEnd(stripeSubscriptionId)
    mockSendEmail.mockResolvedValueOnce({ success: false, message: 'Failed to send email' })

    await expect(handleTrialWillEnd(event)).rejects.toThrow()
    await handleTrialWillEnd(event)

    expect(mockSendEmail).toHaveBeenCalledTimes(2)
  })

  it('sends nothing for a subscription that is no longer trialing', async () => {
    const userId = await createUser()
    const stripeSubscriptionId = await addSubscription(userId, 'active')

    await handleTrialWillEnd(trialWillEnd(stripeSubscriptionId, 'active'))

    expect(mockSendEmail).not.toHaveBeenCalled()
  })

  it('sends nothing when the trial ended before the reminder arrived', async () => {
    const userId = await createUser()
    const stripeSubscriptionId = await addSubscription(userId, 'trialing')
    const event = trialWillEnd(stripeSubscriptionId)
    // A card that already had a trial ends the new one at once; the event still says trialing.
    liveSubscriptions.set(stripeSubscriptionId, { ...event, status: 'past_due', trial_end: null })

    await handleTrialWillEnd(event)

    expect(mockSendEmail).not.toHaveBeenCalled()
  })
  it('sends nothing for a reminder about an end date the trial no longer has', async () => {
    const userId = await createUser()
    const stripeSubscriptionId = await addSubscription(userId, 'trialing')
    const event = trialWillEnd(stripeSubscriptionId)
    // Still trialing, but its end moved after this event was sent.
    liveSubscriptions.set(stripeSubscriptionId, {
      ...event,
      trial_end: (event.trial_end ?? 0) + 7 * 86_400,
    })

    await handleTrialWillEnd(event)

    expect(mockSendEmail).not.toHaveBeenCalled()
  })
})

describe('handleSubscriptionDeleted', () => {
  it.each([
    { label: 'a canceled trial', metadata: null, emails: 1 },
    {
      label: 'a trial canceled for a prepaid card',
      metadata: { trialRefusal: 'card-prepaid' },
      emails: 0,
    },
  ])('sends $emails plan-ended email for $label', async ({ metadata, emails }) => {
    const userId = await createUser()
    const stripeSubscriptionId = await addSubscription(userId, 'trialing')
    const [row] = await db
      .update(subscription)
      .set({ status: 'canceled', metadata })
      .where(eq(subscription.stripeSubscriptionId, stripeSubscriptionId))
      .returning()

    await handleSubscriptionDeleted(row, `evt_${generateId()}`)

    expect(mockSendEmail).toHaveBeenCalledTimes(emails)
  })
})

describe('endProTrial', () => {
  function asSession(userId: string) {
    return { kind: 'session', userId, sessionId: generateId() } as const
  }

  it("ends the caller's own trial now", async () => {
    const userId = await createUser()
    const stripeSubscriptionId = await addSubscription(userId, 'trialing')

    await endProTrial.execute({ principal: asSession(userId), input: {} })

    expect(stripeStub.subscriptions.update).toHaveBeenCalledWith(
      stripeSubscriptionId,
      // A declined first charge must leave the trial running, not start a past-due plan.
      { trial_end: 'now', payment_behavior: 'error_if_incomplete' },
      expect.anything()
    )
  })

  it('refuses a trial already cancelled at period end', async () => {
    const userId = await createUser()
    await addSubscription(userId, 'trialing', { cancelAtPeriodEnd: true })

    await expect(endProTrial.execute({ principal: asSession(userId), input: {} })).rejects.toThrow(
      'There is no free trial to end'
    )
    expect(stripeStub.subscriptions.update).not.toHaveBeenCalled()
  })

  it('reports a declined card as a payer error and keeps the trial', async () => {
    const userId = await createUser()
    await addSubscription(userId, 'trialing')
    stripeStub.subscriptions.update.mockRejectedValueOnce(
      new Stripe.errors.StripeCardError({ type: 'card_error', message: 'Your card was declined.' })
    )

    await expect(endProTrial.execute({ principal: asSession(userId), input: {} })).rejects.toThrow(
      'Your card could not be charged'
    )
  })

  it.each([
    {
      label: "a subscription past Stripe's daily invoice limit",
      refusal: new Stripe.errors.StripeInvalidRequestError({
        type: 'invalid_request_error',
        code: 'rate_limit',
        message: 'You have exceeded the daily invoice limit for this subscription.',
      }),
    },
    {
      label: 'a Stripe rate limit',
      refusal: new Stripe.errors.StripeRateLimitError({
        type: 'rate_limit_error',
        message: 'Too many requests hit the API too quickly.',
      }),
    },
  ])('reports $label as a payer error and keeps the trial', async ({ refusal }) => {
    const userId = await createUser()
    await addSubscription(userId, 'trialing')
    stripeStub.subscriptions.update.mockRejectedValueOnce(refusal)

    await expect(
      endProTrial.execute({ principal: asSession(userId), input: {} })
    ).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringContaining('trial keeps running'),
    })
  })

  it('asks for a different card when the charge is too large for this one', async () => {
    const userId = await createUser()
    await addSubscription(userId, 'trialing')
    stripeStub.subscriptions.update.mockRejectedValueOnce(
      new Stripe.errors.StripeInvalidRequestError({
        type: 'invalid_request_error',
        code: 'amount_too_large',
        message: 'Amount must be no more than the currency maximum.',
      })
    )

    await expect(
      endProTrial.execute({ principal: asSession(userId), input: {} })
    ).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringContaining('different card'),
    })
  })

  it('still fails on a Stripe request fault that is not a refusal', async () => {
    const userId = await createUser()
    await addSubscription(userId, 'trialing')
    const fault = new Stripe.errors.StripeInvalidRequestError({
      type: 'invalid_request_error',
      code: 'resource_missing',
      message: 'No such subscription.',
    })
    stripeStub.subscriptions.update.mockRejectedValueOnce(fault)

    await expect(endProTrial.execute({ principal: asSession(userId), input: {} })).rejects.toBe(
      fault
    )
  })

  it('refuses an account whose plan is already paid', async () => {
    const userId = await createUser()
    await addSubscription(userId, 'active')

    await expect(endProTrial.execute({ principal: asSession(userId), input: {} })).rejects.toThrow(
      'There is no free trial to end'
    )
    expect(stripeStub.subscriptions.update).not.toHaveBeenCalled()
  })

  it("never ends another account's trial", async () => {
    const trialing = await createUser()
    await addSubscription(trialing, 'trialing')
    const caller = await createUser()

    await expect(endProTrial.execute({ principal: asSession(caller), input: {} })).rejects.toThrow(
      'There is no free trial to end'
    )
    expect(stripeStub.subscriptions.update).not.toHaveBeenCalled()
  })
})
