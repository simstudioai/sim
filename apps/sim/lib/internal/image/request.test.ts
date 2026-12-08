import { describe, expect, it } from 'vitest'
import { buildImageGenerationRequest } from '@/lib/internal/image/request'
import { imageGenerationInputSchema } from '@/lib/internal/image/schema'

function build(input: Record<string, unknown>) {
  return buildImageGenerationRequest(
    imageGenerationInputSchema.parse({ apiKey: 'key', prompt: 'draw a lighthouse', ...input })
  )
}

describe('image generation request', () => {
  it('sends a typed OpenAI model as is instead of a catalog fallback', () => {
    const request = build({ provider: 'openai', model: 'typed-model' })

    expect(request.endpoint).toBe('https://api.openai.com/v1/images/generations')
    expect(request.body).toEqual({ model: 'typed-model', prompt: 'draw a lighthouse', n: 1 })
  })

  it('sends a typed Gemini model to its own endpoint', () => {
    const request = build({ provider: 'gemini', model: 'typed-model' })

    expect(request.endpoint).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/typed-model:generateContent'
    )
  })

  it('resolves a padded catalog model to its catalog entry with its settings', () => {
    const request = build({ provider: 'openai', model: '  gpt-image-2.6-flare  ', quality: 'high' })

    expect(request.model.label).not.toBe('gpt-image-2.6-flare')
    expect(request.body).toMatchObject({ model: 'gpt-image-2.6-flare', quality: 'high' })
  })

  it('keeps the retirement error for a padded retired model', () => {
    expect(() => build({ provider: 'openai', model: ' dall-e-3 ' })).toThrow(/retired/)
  })

  it.each([
    'gpt-image-1.5',
    'gpt-image-1.5-2025-12-16',
    'gpt-image-1-mini',
    'chatgpt-image-latest',
  ])('refuses %s, which OpenAI shut down, before a request is sent', (model) => {
    expect(() => build({ provider: 'openai', model })).toThrow(
      `Unknown or retired openai image model: ${model}`
    )
  })

  it.each([
    ['fal-ai/gpt-image-1.5', false],
    ['fal-ai/gpt-image-1.5', true],
    ['fal-ai/gpt-image-1-mini', false],
    ['fal-ai/gpt-image-1-mini', true],
    ['gpt-image-1.5', false],
  ])(
    'refuses %s, which Fal.ai shut down, before a request is sent (hosted key: %s)',
    (model, useHostedCostTracking) => {
      expect(() => build({ provider: 'falai', model, useHostedCostTracking })).toThrow(
        `Unknown or retired falai image model: ${model}`
      )
    }
  )

  it.each(['openai', 'gemini', 'falai', 'higgsfield'])(
    'builds a request for the %s default model',
    (provider) => {
      expect(() => build({ provider })).not.toThrow()
    }
  )

  it('rejects settings on a typed model, which only sends the prompt', () => {
    expect(() => build({ provider: 'openai', model: 'typed-model', quality: 'high' })).toThrow(
      /Remove quality/
    )
  })
})

const PNG = { mimeType: 'image/png', base64: 'cG5n' }
const JPEG = { mimeType: 'image/jpeg', base64: 'anBlZw==' }

function referenceFiles(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    name: `reference-${index}.png`,
    size: 3,
    type: 'image/png',
    key: `execution/workspace/reference-${index}.png`,
  }))
}

function buildWithReferences(
  input: Record<string, unknown>,
  images: { mimeType: string; base64: string }[]
) {
  return buildImageGenerationRequest(
    imageGenerationInputSchema.parse({
      apiKey: 'key',
      prompt: 'draw a lighthouse',
      referenceImages: referenceFiles(images.length),
      ...input,
    }),
    images
  )
}

describe('image generation request with reference images', () => {
  it.each([
    {
      name: 'a model without image input',
      input: { provider: 'higgsfield', model: 'higgsfield-ai/soul/standard' },
      count: 1,
      error: /SOUL does not accept reference images/,
    },
    {
      name: 'more images than a Gemini model takes',
      input: { provider: 'gemini', model: 'gemini-2.5-flash-image' },
      count: 4,
      error: /accepts at most 3 reference images/,
    },
    {
      name: 'a second image for a fal endpoint that takes one',
      input: { provider: 'falai', model: 'fal-ai/flux/dev' },
      count: 2,
      error: /accepts at most 1 reference image$/,
    },
    {
      name: 'a typed model, which sends the prompt only',
      input: { provider: 'openai', model: 'typed-model' },
      count: 1,
      error: /need a listed model/,
    },
  ])('rejects $name before any file is read', ({ input, count, error }) => {
    expect(() =>
      buildImageGenerationRequest(
        imageGenerationInputSchema.parse({
          apiKey: 'key',
          prompt: 'draw a lighthouse',
          referenceImages: referenceFiles(count),
          ...input,
        })
      )
    ).toThrow(error)
  })

  it('sends OpenAI references to image edits as data URLs, keeping the settings', () => {
    const request = buildWithReferences(
      { provider: 'openai', model: 'gpt-image-2', quality: 'high' },
      [PNG, JPEG]
    )

    expect(request.endpoint).toBe('https://api.openai.com/v1/images/edits')
    expect(request.body).toEqual({
      model: 'gpt-image-2',
      prompt: 'draw a lighthouse',
      n: 1,
      size: 'auto',
      quality: 'high',
      images: [
        { image_url: 'data:image/png;base64,cG5n' },
        { image_url: 'data:image/jpeg;base64,anBlZw==' },
      ],
    })
  })

  it('sends Gemini references as inline parts after the prompt', () => {
    const request = buildWithReferences({ provider: 'gemini', model: 'gemini-3.1-flash-image' }, [
      PNG,
      JPEG,
    ])

    expect(request.body.contents).toEqual([
      {
        parts: [
          { text: 'draw a lighthouse' },
          { inlineData: { mimeType: 'image/png', data: 'cG5n' } },
          { inlineData: { mimeType: 'image/jpeg', data: 'anBlZw==' } },
        ],
      },
    ])
  })

  it('sends the first image to edit and the rest as references to a fal edit endpoint', () => {
    const request = buildWithReferences(
      { provider: 'falai', model: 'luma/agent/uni-1/v1/text-to-image' },
      [PNG, JPEG, PNG]
    )

    expect(request.endpoint).toBe('https://queue.fal.run/luma/agent/uni-1/v1/edit')
    expect(request.body).toMatchObject({
      image_url: 'data:image/png;base64,cG5n',
      reference_image_urls: ['data:image/jpeg;base64,anBlZw==', 'data:image/png;base64,cG5n'],
    })
  })
})
