/**
 * Tests for the exported field-analysis helpers in serializer/index.ts
 * (collectBlockFieldIssues / extractBlockParams) — the single source of truth
 * shared by the serializer's required-field validation and the copilot lint.
 */
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { blocksMock, toolsMetadataMock, toolsUtilsMock } from '@sim/testing/mocks'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { svcConfig } = vi.hoisted(() => ({ svcConfig: { value: null as any } }))

vi.mock('@/tools/utils', () => toolsUtilsMock)
vi.mock('@/blocks', () => ({
  ...blocksMock,
  getBlock: (type: string) => (type === 'svc' ? svcConfig.value : blocksMock.getBlock(type)),
}))

import { videoToolBodySchema } from '@/lib/api/contracts/tools/media/video'
import { buildImageGenerationRequest } from '@/lib/internal/image/request'
import { imageGenerationInputSchema } from '@/lib/internal/image/schema'
import { buildDirectVideoRequest } from '@/lib/internal/video/direct-request'
import { buildFalVideoRequest } from '@/lib/internal/video/fal-request'
import { ImageGeneratorV2Block } from '@/blocks/blocks/image_generator'
import { VideoGeneratorV3Block } from '@/blocks/blocks/video_generator'
import { getApiKeyRequiredCondition } from '@/blocks/utils'
import { collectBlockFieldIssues, extractBlockParams } from '@/serializer/index'
import { imageGenerateTool } from '@/tools/image/generate'
import { getToolMetadata, getToolParams } from '@/tools/metadata'

vi.mocked(getToolMetadata).mockImplementation(toolsMetadataMock.getToolMetadata)
vi.mocked(getToolParams).mockImplementation(toolsMetadataMock.getToolParams)

function block(overrides: Record<string, any> = {}) {
  return {
    id: 'b1',
    type: 'x',
    name: 'My Block',
    enabled: true,
    position: { x: 0, y: 0 },
    subBlocks: {},
    outputs: {},
    data: {},
    ...overrides,
  } as any
}

function config(subBlocks: any[], overrides: Record<string, any> = {}) {
  return {
    name: 'X',
    category: 'tools',
    tools: { access: [] },
    subBlocks,
    ...overrides,
  } as any
}

describe('collectBlockFieldIssues', () => {
  it('reports a missing required field (active mode empty)', () => {
    const cfg = config([{ id: 'apiKey', title: 'API Key', type: 'short-input', required: true }])
    const issues = collectBlockFieldIssues(block({ subBlocks: { apiKey: { value: '' } } }), cfg, {})
    expect(issues.missingRequiredFields).toEqual(['API Key'])
    expect(issues.inactiveModeValues).toEqual([])
  })

  it('skips disabled blocks', () => {
    const cfg = config([{ id: 'apiKey', title: 'API Key', type: 'short-input', required: true }])
    const issues = collectBlockFieldIssues(block({ enabled: false }), cfg, {})
    expect(issues).toEqual({
      missingRequiredFields: [],
      missingCredentialFields: [],
      inactiveModeValues: [],
    })
  })

  it('skips trigger-mode blocks', () => {
    const cfg = config([{ id: 'apiKey', title: 'API Key', type: 'short-input', required: true }])
    const issues = collectBlockFieldIssues(block({ triggerMode: true }), cfg, {})
    expect(issues).toEqual({
      missingRequiredFields: [],
      missingCredentialFields: [],
      inactiveModeValues: [],
    })
  })

  it('names an empty account picker as a missing credential, but not a plain field', () => {
    const cfg = config([
      { id: 'credential', title: 'Account', type: 'oauth-input', required: true },
      { id: 'apiKey', title: 'API Key', type: 'short-input', required: true },
    ])
    const issues = collectBlockFieldIssues(
      block({ subBlocks: { credential: { value: '' }, apiKey: { value: '' } } }),
      cfg,
      { credential: '', apiKey: '' }
    )
    expect(issues.missingRequiredFields).toEqual(['Account', 'API Key'])
    expect(issues.missingCredentialFields).toEqual(['Account'])
  })

  it('names an empty manual credential ID field as a missing credential', () => {
    const cfg = config([
      {
        id: 'credential',
        title: 'Account',
        type: 'oauth-input',
        canonicalParamId: 'cred',
        mode: 'basic',
        required: true,
      },
      {
        id: 'manualCredential',
        title: 'Account ID',
        type: 'short-input',
        canonicalParamId: 'cred',
        mode: 'advanced',
        required: true,
      },
    ])
    const issues = collectBlockFieldIssues(
      block({
        subBlocks: { manualCredential: { value: '' } },
        data: { canonicalModes: { cred: 'advanced' } },
      }),
      cfg,
      {}
    )
    expect(issues.missingCredentialFields).toEqual(['Account ID'])
  })

  it('only flags a condition-gated required field when its condition is met', () => {
    const cfg = config([
      { id: 'mode', type: 'dropdown' },
      {
        id: 'topic',
        title: 'Topic',
        type: 'short-input',
        required: { field: 'mode', value: 'advanced' },
      },
    ])

    const inactive = collectBlockFieldIssues(
      block({ subBlocks: { mode: { value: 'basic' } } }),
      cfg,
      { mode: 'basic' }
    )
    expect(inactive.missingRequiredFields).toEqual([])

    const active = collectBlockFieldIssues(
      block({ subBlocks: { mode: { value: 'advanced' } } }),
      cfg,
      { mode: 'advanced' }
    )
    expect(active.missingRequiredFields).toEqual(['Topic'])
  })

  it('flags a credential value stranded on the inactive member', () => {
    const cfg = config([
      {
        id: 'credential',
        title: 'Account',
        type: 'oauth-input',
        canonicalParamId: 'cred',
        mode: 'basic',
        required: true,
      },
      {
        id: 'manualCredential',
        title: 'Account',
        type: 'short-input',
        canonicalParamId: 'cred',
        mode: 'advanced',
        required: true,
      },
    ])

    // canonicalModes forces 'basic', but the value lives on the advanced member.
    const issues = collectBlockFieldIssues(
      block({
        advancedMode: false,
        data: { canonicalModes: { cred: 'basic' } },
        subBlocks: { credential: { value: '' }, manualCredential: { value: 'cred_123' } },
      }),
      cfg,
      { cred: '' }
    )

    expect(issues.inactiveModeValues).toEqual([
      {
        canonicalId: 'cred',
        activeMemberId: 'credential',
        inactiveMemberId: 'manualCredential',
        kind: 'credential',
      },
    ])
    // The active (basic) member is empty + required -> also a missing field.
    expect(issues.missingRequiredFields).toEqual(['Account'])
  })
})

const FRAME_FILE = { id: 'f', name: 'frame.png', url: '', size: 3, type: 'image/png', key: 'k' }
const FAL_VALUES = { provider: 'falai', apiKey: 'test-key', prompt: 'A cinematic sunrise' }

/** Serializes a Video Generator block and maps its params to the video tool body. */
function serializeVideoBlock(
  values: Record<string, unknown>,
  canonicalModes?: Record<string, string>
) {
  svcConfig.value = VideoGeneratorV3Block
  const params = extractBlockParams(
    block({
      type: 'svc',
      data: canonicalModes ? { canonicalModes } : {},
      subBlocks: Object.fromEntries(
        Object.entries(values).map(([id, value]) => [id, { id, type: 'short-input', value }])
      ),
    })
  )
  return videoToolBodySchema.parse(VideoGeneratorV3Block.tools.config?.params?.(params))
}

/** Serializes an Image Generator block and maps its params to the image tool's params. */
function imageBlockParams(
  values: Record<string, unknown>,
  canonicalModes?: Record<string, string>
) {
  svcConfig.value = ImageGeneratorV2Block
  const params = extractBlockParams(
    block({
      type: 'svc',
      data: canonicalModes ? { canonicalModes } : {},
      subBlocks: Object.fromEntries(
        Object.entries(values).map(([id, value]) => [id, { id, type: 'short-input', value }])
      ),
    })
  )
  return { ...params, ...ImageGeneratorV2Block.tools.config?.params?.(params) }
}

/** Serializes an Image Generator block and builds the provider request its run sends. */
function serializeImageBlock(
  values: Record<string, unknown>,
  canonicalModes?: Record<string, string>
) {
  const input = imageGenerationInputSchema.parse(
    imageGenerateTool.operation.input(imageBlockParams(values, canonicalModes) as never)
  )
  const images = (input.referenceImages ?? []).map(() => ({
    mimeType: 'image/png',
    base64: 'cG5n',
  }))
  return buildImageGenerationRequest(input, images)
}

describe('extractBlockParams', () => {
  it.each([
    {
      name: 'saved Luma duration, portrait ratio and resolution',
      settings: {
        provider: 'luma' as const,
        model: 'ray-2',
        duration: '9',
        aspectRatio: '9:16',
        resolution: '4k',
      },
      payload: { duration: '9s', aspect_ratio: '9:16', resolution: '4k' },
    },
    {
      name: 'saved MiniMax duration and disabled prompt optimization',
      settings: {
        provider: 'minimax' as const,
        duration: '10',
        promptOptimizer: false,
      },
      payload: { duration: 10, prompt_optimizer: false },
    },
    {
      name: 'MiniMax Pro preference on a 720P-only model',
      settings: { provider: 'minimax' as const, model: 'T2V-01', endpoint: 'pro' },
      payload: { model: 'T2V-01', resolution: '720P' },
    },
    {
      name: 'Runway default duration with a reference image',
      settings: {
        provider: 'runway' as const,
        visualReferenceUpload: [
          {
            id: 'reference',
            name: 'image.png',
            url: '/api/files/image.png',
            key: 'workspace/reference.png',
            size: 5,
            type: 'image/png',
          },
        ],
      },
      payload: { model: 'gen4_turbo', duration: 5 },
    },
    {
      name: 'current Google default without a retired duration',
      settings: { provider: 'veo' as const },
      payload: {
        model: 'gemini-omni-1.1-flash',
        response_format: { type: 'video', delivery: 'uri' },
      },
    },
  ])('preserves $name through serialization into the provider request', ({ settings, payload }) => {
    const request = buildDirectVideoRequest({
      ...serializeVideoBlock({ apiKey: 'test-key', prompt: 'A cinematic sunrise', ...settings }),
      provider: settings.provider,
    })
    expect(request.body).toMatchObject(payload)
  })

  it.each([
    {
      name: 'a frame is attached after picking a prompt-only aspect ratio',
      model: 'bytedance/seedance-2.5/text-to-video',
      aspectRatio: '16:9',
      frame: true,
      endpoint: 'bytedance/seedance-2.5/image-to-video',
    },
    {
      name: 'the frame is removed after picking a frame-only aspect ratio',
      model: 'fal-ai/bytedance/seedance/v1/pro/text-to-video',
      aspectRatio: 'auto',
      frame: false,
      endpoint: 'fal-ai/bytedance/seedance/v1/pro/text-to-video',
    },
  ])(
    'sends the model default for a fal setting the endpoint rejects when $name',
    ({ model, aspectRatio, frame, endpoint }) => {
      const request = buildFalVideoRequest({
        ...serializeVideoBlock({
          ...FAL_VALUES,
          model,
          falAspectRatio: aspectRatio,
          ...(frame ? { visualReferenceInput: FRAME_FILE } : {}),
        }),
        provider: 'falai',
      })
      expect(request.endpoint).toBe(endpoint)
      expect(request.body).not.toHaveProperty('aspect_ratio')
    }
  )

  it.each([
    {
      name: 'a frame left in the inactive upload',
      mode: 'advanced',
      frameField: 'visualReferenceUpload',
    },
    {
      name: 'a frame left in the inactive reference input',
      mode: 'basic',
      frameField: 'visualReferenceInput',
    },
  ])('keeps a prompt-only fal setting with $name', ({ mode, frameField }) => {
    const request = buildFalVideoRequest({
      ...serializeVideoBlock(
        {
          ...FAL_VALUES,
          model: 'alibaba/happy-horse/text-to-video',
          falAspectRatio: '16:9',
          [frameField]: FRAME_FILE,
        },
        { visualReference: mode }
      ),
      provider: 'falai',
    })
    expect(request.endpoint).toBe('alibaba/happy-horse/text-to-video')
    expect(request.body).toMatchObject({ aspect_ratio: '16:9' })
  })

  it('drops an image size the edit endpoint has no field for once a reference is attached', () => {
    const request = serializeImageBlock({
      ...FAL_VALUES,
      model: 'fal-ai/flux/dev',
      size: 'landscape_16_9',
      referenceImagesUpload: [FRAME_FILE],
    })
    expect(request.endpoint).toBe('https://queue.fal.run/fal-ai/flux/dev/image-to-image')
    expect(request.body).not.toHaveProperty('image_size')
    expect(request.body).toMatchObject({ image_url: 'data:image/png;base64,cG5n' })
  })

  const FLUX_DEV_VALUES = { ...FAL_VALUES, model: 'fal-ai/flux/dev', size: 'landscape_16_9' }

  it.each([
    {
      name: 'the inactive upload',
      mode: 'advanced',
      values: { ...FLUX_DEV_VALUES, referenceImagesUpload: [FRAME_FILE] },
      endpoint: 'https://queue.fal.run/fal-ai/flux/dev',
      body: { image_size: 'landscape_16_9' },
    },
    {
      name: 'the inactive reference input',
      mode: 'basic',
      values: { ...FLUX_DEV_VALUES, referenceImagesInput: [FRAME_FILE] },
      endpoint: 'https://queue.fal.run/fal-ai/flux/dev',
      body: { image_size: 'landscape_16_9' },
    },
    {
      name: 'the upload of a model that takes no references',
      mode: 'basic',
      values: {
        provider: 'higgsfield',
        model: 'higgsfield-ai/soul/standard',
        apiKey: 'test-key',
        prompt: 'A cinematic sunrise',
        referenceImagesUpload: [FRAME_FILE],
      },
      endpoint: 'https://api.higgsfield.ai/higgsfield-ai/soul/standard',
      body: { prompt: 'A cinematic sunrise' },
    },
  ])(
    'keeps the prompt-only request with a reference left in $name',
    ({ mode, values, endpoint, body }) => {
      const request = serializeImageBlock(values, { referenceImages: mode })
      expect(request.endpoint).toBe(endpoint)
      expect(request.body).toMatchObject(body)
      expect(request.body).not.toHaveProperty('image_url')
    }
  )

  it('drops a size only the edit endpoint takes once the reference is removed', () => {
    const request = serializeImageBlock({ ...FAL_VALUES, model: 'fal-ai/flux-2-pro', size: 'auto' })
    expect(request.endpoint).toBe('https://queue.fal.run/fal-ai/flux-2-pro')
    expect(request.body).not.toHaveProperty('image_size')
  })

  it('passes a reference that is not a file on to be resolved, never running prompt-only', () => {
    const params = imageBlockParams(
      { ...FLUX_DEV_VALUES, referenceImagesInput: 'https://cdn.example/image.png' },
      { referenceImages: 'advanced' }
    )
    expect(params).toMatchObject({ referenceImages: ['https://cdn.example/image.png'] })
  })

  it('sends the model default for a Runway setting the start frame endpoint rejects', () => {
    const request = buildDirectVideoRequest({
      ...serializeVideoBlock({
        provider: 'runway',
        apiKey: 'test-key',
        model: 'kling_4',
        prompt: 'A cinematic sunrise',
        aspectRatio: '1920:1080',
        visualReferenceInput: FRAME_FILE,
      }),
      provider: 'runway',
    })
    expect(request.body).not.toHaveProperty('ratio')
  })

  it('resolves a canonical pair to its canonical id (advanced value wins when basic empty)', () => {
    svcConfig.value = config([
      {
        id: 'credential',
        title: 'Account',
        type: 'oauth-input',
        canonicalParamId: 'cred',
        mode: 'basic',
      },
      {
        id: 'manualCredential',
        title: 'Account',
        type: 'short-input',
        canonicalParamId: 'cred',
        mode: 'advanced',
      },
    ])

    const params = extractBlockParams(
      block({
        type: 'svc',
        advancedMode: false,
        subBlocks: { credential: { value: '' }, manualCredential: { value: 'cred_123' } },
      })
    )

    expect(params.cred).toBe('cred_123')
    expect(params.credential).toBeUndefined()
    expect(params.manualCredential).toBeUndefined()
  })

  describe('legacy advancedMode', () => {
    /**
     * `advancedMode` is a block flag the editor stopped writing in #6458, but stored workflows
     * still carry it. It means "the ADVANCED member of a pair wins", which only has meaning for a
     * group that has one.
     */
    const nonPair = () =>
      config([
        {
          id: 'personalApiKey',
          title: 'Personal API Key',
          type: 'short-input',
          canonicalParamId: 'apiKey',
          required: true,
        },
      ])

    it('keeps a canonical group that has no advanced member', () => {
      svcConfig.value = nonPair()

      const params = extractBlockParams(
        block({
          type: 'svc',
          advancedMode: true,
          subBlocks: { personalApiKey: { value: 'phx_secret' } },
        })
      )

      // Regression: forcing 'advanced' on a group with no advanced member left `chosen`
      // undefined while the source-id sweep still deleted `personalApiKey`, so the block
      // serialized with neither key and failed at run time on a field the user had filled.
      expect(params.apiKey).toBe('phx_secret')
      expect(params.personalApiKey).toBeUndefined()
    })

    it('does not report the surviving value as a missing required field', () => {
      const cfg = nonPair()
      const state = block({
        type: 'svc',
        advancedMode: true,
        subBlocks: { personalApiKey: { value: 'phx_secret' } },
      })

      expect(
        collectBlockFieldIssues(state, cfg, extractBlockParams(state)).missingRequiredFields
      ).toEqual([])
    })
  })
})

describe('collectBlockFieldIssues with the model API Key rule', () => {
  afterEach(resetEnvFlagsMock)

  const cfg = config([
    { id: 'model', title: 'Model', type: 'combobox' },
    { id: 'apiKey', title: 'API Key', type: 'short-input', required: getApiKeyRequiredCondition() },
  ])
  const missing = (model: string) =>
    collectBlockFieldIssues(
      block({ subBlocks: { model: { value: model }, apiKey: { value: '' } } }),
      cfg,
      { model, apiKey: '' }
    ).missingRequiredFields

  it('lets a BYOK-only gateway model run on hosted Sim with the key empty', () => {
    setEnvFlags({ isHosted: true })
    expect(missing('vercel-ai-gateway/google/gemini-3.6-flash')).toEqual([])
    expect(missing('vercel-ai-gateway/<start.model>')).toEqual([])
  })

  it('still asks for the key on self-hosted Sim, and for a bare model reference on hosted', () => {
    setEnvFlags({ isHosted: false })
    expect(missing('vercel-ai-gateway/google/gemini-3.6-flash')).toEqual(['API Key'])
    setEnvFlags({ isHosted: true })
    expect(missing('<start.model>')).toEqual(['API Key'])
  })
})
