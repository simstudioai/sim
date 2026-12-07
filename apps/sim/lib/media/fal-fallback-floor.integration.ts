/**
 * A hosted fal generation completed while fal's receipt and price estimate are both unavailable,
 * through each real entry point, then settled against a real usage ledger once the exact charge
 * lands. Every entry point must report the floor for the media it generates, whatever its endpoint
 * id says: a floor above the exact charge is never refunded, so settlement records nothing. The
 * test settles the reported cost directly under each surface's ledger source and markup; the
 * initial charge and settlement scheduling are the callers' and are not exercised here. A Mothership
 * generation whose result fetch fails after fal completes it is still billed, and a Mothership audio
 * model outside the hosted allowlist is refused before anything is submitted. Only
 * fal's HTTP API, the DNS-pinned fetch it reaches through, and file storage are stubbed.
 */
import { db } from '@sim/db'
import { organization, usageLog, user, userStats } from '@sim/db/schema'
import {
  executionLimitsMock,
  executionLimitsMockFns,
} from '@sim/testing/mocks/execution-limits.mock'
import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { uploadsCopilotMock, uploadsCopilotMockFns } from '@sim/testing/mocks/uploads-copilot.mock'
import { utilsHelpersMock } from '@sim/testing/mocks/utils-helpers.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)
vi.mock('@sim/utils/helpers', () => utilsHelpersMock)
vi.mock('@/lib/core/execution-limits', () => executionLimitsMock)
vi.mock('@/lib/uploads/contexts/copilot', () => uploadsCopilotMock)

import { executeImageGeneration } from '@/lib/internal/image/operations'
import { generateVideo } from '@/lib/internal/video/client'
import { generateFalAudio } from '@/lib/media/falai-audio'
import { generateFalVideo } from '@/lib/media/falai-video'
import {
  FALAI_AUDIO_FALLBACK_PROVIDER_COST_DOLLARS,
  FALAI_HOSTED_KEY_MARKUP_MULTIPLIER,
  FALAI_IMAGE_FALLBACK_PROVIDER_COST_DOLLARS,
  FALAI_VIDEO_FALLBACK_PROVIDER_COST_DOLLARS,
  type FalAICostMetadata,
} from '@/lib/tools/falai-pricing'
import {
  type FalAICostSettlementPayload,
  MOTHERSHIP_FAL_AT_COST_MULTIPLIER,
  settleFalAICost,
} from '@/lib/tools/falai-settlement'

const HOSTED_KEY_ENV_VAR = 'FALAI_API_KEY_1'
const HOSTED_KEY = 'hosted-fixture-key'
/** What fal later records for each request: a few cents above the correct floor. */
const EXACT_CHARGE_ABOVE_FLOOR_DOLLARS = 0.03
const userIds: string[] = []
const organizationIds: string[] = []

/**
 * fal's queue, results and billing API in one process. Every request completes at once; the
 * pricing estimate always fails, and the billing receipt exists only once a test records it.
 */
class FakeFal {
  readonly receipts = new Map<string, number>()
  readonly submittedEndpoints: string[] = []
  private readonly endpointByRequest = new Map<string, string>()
  private result: Record<string, unknown> = {}
  private resultStatus = 200

  completeWith(result: Record<string, unknown>) {
    this.result = result
  }

  /** Completes every request, then fails to serve its result with `status`. */
  failResultWith(status: number) {
    this.resultStatus = status
  }

  handle = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin === 'https://api.fal.ai') return this.billing(url)
    if (url.origin !== 'https://queue.fal.run') {
      throw new Error(`Unexpected outbound request to ${url.origin}`)
    }

    const [app, rest] = url.pathname.slice(1).split('/requests/')
    if (rest === undefined) {
      const requestId = `fal-request-${generateId()}`
      this.submittedEndpoints.push(app)
      this.endpointByRequest.set(requestId, app)
      const requestUrl = `https://queue.fal.run/${app.split('/', 2).join('/')}/requests/${requestId}`
      return Response.json({
        request_id: requestId,
        status_url: `${requestUrl}/status`,
        response_url: requestUrl,
      })
    }
    const [requestId, action] = rest.split('/')
    if (!this.endpointByRequest.has(requestId)) return new Response(null, { status: 404 })
    if (action === 'status') return Response.json({ status: 'COMPLETED' })
    if (action === 'cancel' || init?.method === 'PUT') return new Response(null, { status: 200 })
    if (this.resultStatus !== 200) {
      return new Response('upstream unavailable', { status: this.resultStatus })
    }
    return Response.json(this.result)
  }

  private billing(url: URL): Response {
    if (url.pathname === '/v1/models/pricing/estimate') {
      return new Response('pricing unavailable', { status: 500 })
    }
    if (url.pathname !== '/v1/models/billing-events') return new Response(null, { status: 404 })
    const requestId = url.searchParams.get('request_id') ?? ''
    const charge = this.receipts.get(requestId)
    return Response.json({
      billing_events:
        charge === undefined
          ? []
          : [
              {
                request_id: requestId,
                endpoint_id: this.endpointByRequest.get(requestId),
                output_units: 1,
                unit_price: charge,
                percent_discount: null,
                cost_estimate_nano_usd: Math.round(charge * 1_000_000_000),
              },
            ],
    })
  }
}

function dataUri(contentType: string): string {
  return `data:${contentType};base64,${Buffer.from('generated media').toString('base64')}`
}

async function createPayer(): Promise<{ userId: string; organizationId: string }> {
  const userId = `fal-floor-user-${generateId()}`
  const now = new Date()
  await db.insert(user).values({
    id: userId,
    name: 'Fal Floor Test',
    email: `${userId}@fal-floor.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(userStats).values({ id: generateId(), userId })
  userIds.push(userId)
  const organizationId = `fal-floor-org-${generateId()}`
  await db
    .insert(organization)
    .values({ id: organizationId, name: 'Fal Floor Org', slug: organizationId })
  organizationIds.push(organizationId)
  return { userId, organizationId }
}

/** Settles a generation billed on its floor once fal records the exact charge. */
async function settle(cost: FalAICostMetadata, exactChargeDollars: number, surface: Surface) {
  fal.receipts.set(cost.requestId, exactChargeDollars)
  const { userId, organizationId } = await createPayer()
  const outcome = await settleFalAICost({
    envVarName: HOSTED_KEY_ENV_VAR,
    endpointId: cost.endpointId,
    requestId: cost.requestId,
    billedProviderCostDollars: cost.costDollars,
    markupMultiplier: surface.markupMultiplier,
    ledger: {
      source: surface.source,
      billingAttribution: {
        actorUserId: userId,
        workspaceId: null,
        organizationId,
        billedAccountUserId: userId,
        billingEntity: { type: 'organization', id: organizationId },
        billingPeriod: { start: '2026-12-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' },
        payerSubscription: null,
      },
    },
  })
  const rows = await db
    .select({ cost: usageLog.cost })
    .from(usageLog)
    .where(eq(usageLog.userId, userId))
  return { outcome, ledgerCosts: rows.map((row) => Number(row.cost)) }
}

/** How a surface bills hosted fal: a workflow tool marks it up, Mothership bills it at cost. */
interface Surface {
  source: FalAICostSettlementPayload['ledger']['source']
  markupMultiplier: number
}
const WORKFLOW_TOOL: Surface = {
  source: 'workflow',
  markupMultiplier: FALAI_HOSTED_KEY_MARKUP_MULTIPLIER,
}
const MOTHERSHIP: Surface = {
  source: 'copilot',
  markupMultiplier: MOTHERSHIP_FAL_AT_COST_MULTIPLIER,
}

/** Runs one hosted generation and returns the cost it reported at completion. */
type Generation = () => Promise<FalAICostMetadata | undefined>

const generations: Array<{
  name: string
  floor: number
  surface: Surface
  endpoint: string
  result: Record<string, unknown>
  generate: Generation
}> = [
  {
    // An image endpoint id with no image keyword: the case the endpoint name never identified.
    name: 'image operation',
    floor: FALAI_IMAGE_FALLBACK_PROVIDER_COST_DOLLARS,
    surface: WORKFLOW_TOOL,
    endpoint: 'ideogram/v4.5',
    result: { images: [{ url: dataUri('image/png') }] },
    generate: async () => {
      const response = await executeImageGeneration(
        {
          provider: 'falai',
          apiKey: HOSTED_KEY,
          model: 'ideogram/v4.5',
          prompt: 'a lighthouse at dusk',
          useHostedCostTracking: true,
        },
        { userId: 'fal-floor-image-user', requestId: generateId() }
      )
      expect(response.status).toBe(200)
      return (await response.json()).__falaiBilling
    },
  },
  {
    name: 'video operation client',
    floor: FALAI_VIDEO_FALLBACK_PROVIDER_COST_DOLLARS,
    surface: WORKFLOW_TOOL,
    endpoint: 'alibaba/happy-horse/text-to-video',
    result: { video: { url: dataUri('video/mp4') } },
    generate: async () => {
      const generated = await generateVideo(
        {
          provider: 'falai',
          apiKey: HOSTED_KEY,
          model: 'alibaba/happy-horse/text-to-video',
          prompt: 'a lighthouse at dusk',
          useHostedCostTracking: true,
        },
        { requestId: generateId() }
      )
      return generated.falaiCost
    },
  },
  {
    name: 'Mothership video generator',
    floor: FALAI_VIDEO_FALLBACK_PROVIDER_COST_DOLLARS,
    surface: MOTHERSHIP,
    endpoint: 'fal-ai/veo3.1/fast',
    result: { video: { url: dataUri('video/mp4') } },
    generate: async () => {
      let billed: FalAICostMetadata | undefined
      await generateFalVideo({
        prompt: 'a lighthouse at dusk',
        onCost: async (cost) => {
          billed = cost
        },
      })
      return billed
    },
  },
  {
    name: 'Mothership speech generator',
    floor: FALAI_AUDIO_FALLBACK_PROVIDER_COST_DOLLARS,
    surface: MOTHERSHIP,
    endpoint: 'fal-ai/gemini-3.1-flash-tts',
    result: { audio: { url: dataUri('audio/mpeg') } },
    generate: async () => {
      let billed: FalAICostMetadata | undefined
      await generateFalAudio({
        prompt: 'the lighthouse is open',
        type: 'speech',
        onCost: async (cost) => {
          billed = cost
        },
      })
      return billed
    },
  },
  {
    name: 'Mothership voice clone',
    floor: FALAI_AUDIO_FALLBACK_PROVIDER_COST_DOLLARS,
    surface: MOTHERSHIP,
    endpoint: 'fal-ai/f5-tts',
    result: { audio_url: { url: dataUri('audio/mpeg') } },
    generate: async () => {
      let billed: FalAICostMetadata | undefined
      await generateFalAudio({
        prompt: 'the lighthouse is open',
        voiceSampleDataUri: dataUri('audio/wav'),
        onCost: async (cost) => {
          billed = cost
        },
      })
      return billed
    },
  },
]

let fal: FakeFal

beforeEach(() => {
  fal = new FakeFal()
  vi.stubGlobal('fetch', fal.handle)
  vi.stubEnv('FALAI_API_KEY_COUNT', '1')
  vi.stubEnv(HOSTED_KEY_ENV_VAR, HOSTED_KEY)
  executionLimitsMockFns.mockGetMaxExecutionTimeout.mockReturnValue(60_000)
  inputValidationMockFns.mockValidateUrlWithDNS.mockResolvedValue({
    isValid: true,
    resolvedIP: '203.0.113.1',
    originalHostname: 'queue.fal.run',
  })
  inputValidationMockFns.mockSecureFetchWithPinnedIP.mockImplementation(
    (url: string, _ip: string, options?: RequestInit) => fal.handle(url, options)
  )
  uploadsCopilotMockFns.mockUploadCopilotFile.mockResolvedValue({
    url: 'https://sim.test/generated.png',
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

afterAll(async () => {
  if (userIds.length > 0) {
    await db.delete(usageLog).where(inArray(usageLog.userId, userIds))
    await db.delete(user).where(inArray(user.id, userIds))
  }
  if (organizationIds.length > 0) {
    await db.delete(organization).where(inArray(organization.id, organizationIds))
  }
})

describe('hosted fal fallback floor', () => {
  it.each(generations)(
    '$name reports its own media floor and settles only the shortfall',
    async ({ floor, surface, endpoint, result, generate }) => {
      fal.completeWith(result)

      const billed = await generate()

      expect(fal.submittedEndpoints).toEqual([endpoint])
      expect(billed).toMatchObject({
        endpointId: endpoint,
        source: 'fallback_floor',
        costDollars: floor,
      })

      const exactCharge = floor + EXACT_CHARGE_ABOVE_FLOOR_DOLLARS
      const { outcome, ledgerCosts } = await settle(
        billed as FalAICostMetadata,
        exactCharge,
        surface
      )
      expect(outcome).toBe('charged')
      expect(ledgerCosts).toHaveLength(1)
      expect(ledgerCosts[0]).toBeCloseTo(
        EXACT_CHARGE_ABOVE_FLOOR_DOLLARS * surface.markupMultiplier,
        6
      )
    }
  )
})

describe('a Mothership generation fal completes but whose result cannot be read', () => {
  const mothershipGenerators: Array<{
    name: string
    floor: number
    endpoint: string
    generate: (onCost: (cost: FalAICostMetadata) => Promise<void>) => Promise<unknown>
  }> = [
    {
      name: 'video',
      floor: FALAI_VIDEO_FALLBACK_PROVIDER_COST_DOLLARS,
      endpoint: 'fal-ai/veo3.1/fast',
      generate: (onCost) => generateFalVideo({ prompt: 'a lighthouse at dusk', onCost }),
    },
    {
      name: 'speech',
      floor: FALAI_AUDIO_FALLBACK_PROVIDER_COST_DOLLARS,
      endpoint: 'fal-ai/gemini-3.1-flash-tts',
      generate: (onCost) => generateFalAudio({ prompt: 'the lighthouse is open', onCost }),
    },
  ]

  it.each(mothershipGenerators)(
    '$name is billed once at its floor and settles the shortfall',
    async ({ floor, endpoint, generate }) => {
      fal.failResultWith(503)
      const billed: FalAICostMetadata[] = []

      await expect(
        generate(async (cost) => {
          billed.push(cost)
        })
      ).rejects.toThrow('Fal.ai result unavailable (HTTP 503)')

      expect(fal.submittedEndpoints).toEqual([endpoint])
      expect(billed).toEqual([
        expect.objectContaining({
          endpointId: endpoint,
          source: 'fallback_floor',
          costDollars: floor,
        }),
      ])
      const { outcome, ledgerCosts } = await settle(
        billed[0],
        floor + EXACT_CHARGE_ABOVE_FLOOR_DOLLARS,
        MOTHERSHIP
      )
      expect(outcome).toBe('charged')
      expect(ledgerCosts).toHaveLength(1)
      expect(ledgerCosts[0]).toBeCloseTo(EXACT_CHARGE_ABOVE_FLOOR_DOLLARS, 6)
    }
  )
})

describe('a Mothership audio model outside the hosted allowlist', () => {
  it.each([
    ['a video model asked for speech', { type: 'speech', model: 'fal-ai/veo3.1/fast' }],
    [
      'a speech model asked for sound effects',
      { type: 'sfx', model: 'fal-ai/gemini-3.1-flash-tts' },
    ],
    ['an unknown music model', { type: 'music', model: 'fal-ai/stable-audio' }],
    [
      'a video model asked to clone a voice',
      { model: 'fal-ai/veo3.1/fast', voiceSampleDataUri: dataUri('audio/wav') },
    ],
  ] as const)('refuses %s without submitting or billing it', async (_label, request) => {
    const onCost = vi.fn(async () => {})

    await expect(
      generateFalAudio({ prompt: 'the lighthouse is open', onCost, ...request })
    ).rejects.toThrow(`Model "${request.model}" is not available`)

    expect(fal.submittedEndpoints).toEqual([])
    expect(onCost).not.toHaveBeenCalled()
  })
})
