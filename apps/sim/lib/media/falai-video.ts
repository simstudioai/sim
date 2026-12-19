import { isRecordLike } from '@sim/utils/object'
import {
  downloadFalMedia,
  extractFalMediaUrl,
  type FalCostRecorder,
  getFalApiKey,
  getNumberProp,
  recordFalCost,
  runFalQueue,
} from '@/lib/media/falai'
import type { FalAICostMetadata } from '@/lib/tools/falai-pricing'

type DurationFormat = 'number' | 'seconds' | 'string'

/**
 * A request's price on fal's list, from `low` to `high`. They differ where the request leaves a
 * price-setting input to the model (seedance picks its own length when given none) or where fal's
 * own pages give two figures for the same thing.
 */
interface ListPrice {
  low: number
  high: number
}

/** A rate fal lists, or the span between two figures its pages give for it. */
type ListedRate = number | ListPrice

interface VideoSeconds {
  min: number
  max: number
  /** The length fal makes when given none; unset when the model picks it. */
  default?: number
}

/**
 * How fal prices a model's videos, from its model pages and pricing API. Keys are the resolutions
 * the model makes; a model without a resolution setting has the one key `default`.
 */
type FalVideoPricing =
  | {
      per: 'second'
      seconds: VideoSeconds
      defaultResolution: string
      rates: Record<string, { audio: ListedRate; silent: ListedRate }>
    }
  | {
      /**
       * fal bills (width × height × (24 × seconds + 1)) / 1024 tokens, whole tokens. `pixels` is
       * the 16:9 frame's; other aspect ratios differ by a few percent, inside the billed share's
       * margin.
       */
      per: 'token'
      seconds: VideoSeconds
      defaultResolution: string
      tiers: Record<string, { pixels: number; dollarsPerToken: number }>
    }
  | {
      per: 'video'
      defaultResolution: string
      rates: Record<string, ListedRate>
    }

const VEO_SECONDS: VideoSeconds = { min: 4, max: 8, default: 8 }
const SEEDANCE_SECONDS: VideoSeconds = { min: 4, max: 15 }

interface FalVideoModelConfig {
  endpoint: string
  /** Image-to-video endpoint variant, when the model supports a start-frame image. */
  i2vEndpoint?: string
  durationFormat?: DurationFormat
  supportsAspectRatio?: boolean
  supportsResolution?: boolean
  supportsGenerateAudio?: boolean
  supportsNegativePrompt?: boolean
  supportsPromptOptimizer?: boolean
  pricing: FalVideoPricing
}

/** Latest-generation models exposed by the Copilot video operation. */
const VIDEO_MODELS: Record<string, FalVideoModelConfig> = {
  'veo-3.1': {
    endpoint: 'fal-ai/veo3.1',
    i2vEndpoint: 'fal-ai/veo3.1/image-to-video',
    durationFormat: 'seconds',
    supportsAspectRatio: true,
    supportsResolution: true,
    supportsGenerateAudio: true,
    supportsNegativePrompt: true,
    pricing: {
      per: 'second',
      seconds: VEO_SECONDS,
      defaultResolution: '720p',
      rates: {
        '720p': { audio: 0.4, silent: 0.2 },
        '1080p': { audio: 0.4, silent: 0.2 },
        '4k': { audio: 0.6, silent: 0.4 },
      },
    },
  },
  'veo-3.1-fast': {
    endpoint: 'fal-ai/veo3.1/fast',
    i2vEndpoint: 'fal-ai/veo3.1/fast/image-to-video',
    durationFormat: 'seconds',
    supportsAspectRatio: true,
    supportsResolution: true,
    supportsGenerateAudio: true,
    supportsNegativePrompt: true,
    pricing: {
      per: 'second',
      seconds: VEO_SECONDS,
      defaultResolution: '720p',
      rates: {
        '720p': { audio: 0.15, silent: 0.1 },
        '1080p': { audio: 0.15, silent: 0.1 },
        '4k': { audio: 0.35, silent: 0.3 },
      },
    },
  },
  'veo-3.1-lite': {
    endpoint: 'fal-ai/veo3.1/lite',
    i2vEndpoint: 'fal-ai/veo3.1/lite/image-to-video',
    durationFormat: 'seconds',
    supportsAspectRatio: true,
    supportsResolution: true,
    supportsGenerateAudio: true,
    supportsNegativePrompt: true,
    pricing: {
      per: 'second',
      seconds: VEO_SECONDS,
      defaultResolution: '720p',
      rates: {
        '720p': { audio: 0.05, silent: 0.03 },
        '1080p': { audio: 0.08, silent: 0.05 },
      },
    },
  },
  'seedance-2.0': {
    endpoint: 'bytedance/seedance-2.0/text-to-video',
    i2vEndpoint: 'bytedance/seedance-2.0/image-to-video',
    durationFormat: 'string',
    supportsAspectRatio: true,
    supportsResolution: true,
    supportsGenerateAudio: true,
    pricing: {
      per: 'token',
      seconds: SEEDANCE_SECONDS,
      defaultResolution: '720p',
      tiers: {
        '480p': { pixels: 864 * 496, dollarsPerToken: 0.000014 },
        '720p': { pixels: 1280 * 720, dollarsPerToken: 0.000014 },
        '1080p': { pixels: 1920 * 1080, dollarsPerToken: 0.000014 },
        '4k': { pixels: 3840 * 2160, dollarsPerToken: 0.000008 },
      },
    },
  },
  'seedance-2.0-fast': {
    endpoint: 'bytedance/seedance-2.0/fast/text-to-video',
    i2vEndpoint: 'bytedance/seedance-2.0/fast/image-to-video',
    durationFormat: 'string',
    supportsAspectRatio: true,
    supportsResolution: true,
    supportsGenerateAudio: true,
    pricing: {
      per: 'token',
      seconds: SEEDANCE_SECONDS,
      defaultResolution: '720p',
      tiers: {
        '480p': { pixels: 864 * 496, dollarsPerToken: 0.0000112 },
        '720p': { pixels: 1280 * 720, dollarsPerToken: 0.0000112 },
      },
    },
  },
  'kling-v3-pro': {
    endpoint: 'fal-ai/kling-video/v3/pro/text-to-video',
    i2vEndpoint: 'fal-ai/kling-video/v3/pro/image-to-video',
    durationFormat: 'string',
    supportsAspectRatio: true,
    supportsGenerateAudio: true,
    pricing: {
      per: 'second',
      seconds: { min: 3, max: 15, default: 5 },
      defaultResolution: 'default',
      rates: { default: { audio: 0.168, silent: 0.112 } },
    },
  },
  'minimax-hailuo-2.3-pro': {
    endpoint: 'fal-ai/minimax/hailuo-2.3/pro/text-to-video',
    supportsPromptOptimizer: true,
    pricing: { per: 'video', defaultResolution: 'default', rates: { default: 0.49 } },
  },
  'wan-2.2-a14b-turbo': {
    endpoint: 'fal-ai/wan/v2.2-a14b/text-to-video/turbo',
    supportsAspectRatio: true,
    supportsResolution: true,
    pricing: {
      per: 'video',
      defaultResolution: '720p',
      rates: { '480p': 0.05, '580p': 0.075, '720p': 0.1 },
    },
  },
  'ltx-2.3': {
    endpoint: 'fal-ai/ltx-2.3/text-to-video',
    durationFormat: 'number',
    supportsAspectRatio: true,
    supportsResolution: true,
    supportsGenerateAudio: true,
    // fal's page lists both $0.06 and $0.08 a second at 1080p, and so on up.
    pricing: {
      per: 'second',
      seconds: { min: 6, max: 10, default: 6 },
      defaultResolution: '1080p',
      rates: {
        '1080p': { audio: { low: 0.06, high: 0.08 }, silent: { low: 0.06, high: 0.08 } },
        '1440p': { audio: { low: 0.12, high: 0.16 }, silent: { low: 0.12, high: 0.16 } },
        '2160p': { audio: { low: 0.24, high: 0.32 }, silent: { low: 0.24, high: 0.32 } },
      },
    },
  },
}

// Default to Veo 3.1 Fast: the same Veo model family — good 1080p video with native
// 48kHz audio + lip-sync — at ~1/3 the cost of Standard (~$0.15/s vs ~$0.40/s). The
// gap is surface detail / 4K, not "good vs bad". The agent overrides to veo-3.1
// (Standard) only when the user explicitly asks for very high / premium quality.
const DEFAULT_VIDEO_MODEL = 'veo-3.1-fast'

export interface GenerateFalVideoParams {
  prompt: string
  model?: string
  aspectRatio?: string
  resolution?: string
  duration?: number
  generateAudio?: boolean
  /** Things to exclude from the generation, e.g. "no background music" (Veo models). */
  negativePrompt?: string
  promptOptimizer?: boolean
  /** Optional start-frame image as a data URI; when set, routes to the model's image-to-video endpoint. */
  imageDataUri?: string
  /** Ends the generation: the queued request is cancelled and every wait stops. */
  signal?: AbortSignal
  /**
   * Called with the request's highest list price before fal starts it, so its payer can set that
   * aside; a throw stops the generation before fal is asked.
   */
  holdCost?: (maxCostDollars: number) => Promise<void>
  /** Bills the generation once fal completes it, even if a Stop then ends the download. */
  onCost: FalCostRecorder
}

export interface GeneratedVideo {
  buffer: Buffer
  contentType: string
  width?: number
  height?: number
  model: string
  endpoint: string
  jobId: string
  cost: FalAICostMetadata
}

function formatDuration(
  format: DurationFormat | undefined,
  duration?: number
): string | number | undefined {
  if (!format || duration === undefined) return undefined
  if (format === 'number') return duration
  if (format === 'seconds') return `${duration}s`
  return String(duration)
}

/** The request inputs fal prices a video by, as sent: unset means the model's own default. */
interface PricedVideoRequest {
  resolution?: string
  seconds?: number
  audio?: boolean
}

function span(rate: ListedRate): ListPrice {
  return typeof rate === 'number' ? { low: rate, high: rate } : rate
}

function spanOf(prices: ListPrice[]): ListPrice {
  return {
    low: Math.min(...prices.map((price) => price.low)),
    high: Math.max(...prices.map((price) => price.high)),
  }
}

/** The tier a request is priced at; a resolution the model does not list spans every tier. */
function pricedTiers<T>(
  tiers: Record<string, T>,
  defaultResolution: string,
  resolution: string | undefined
): T[] {
  const tier = tiers[resolution?.toLowerCase() ?? defaultResolution]
  return tier === undefined ? Object.values(tiers) : [tier]
}

function pricedSeconds(length: VideoSeconds, seconds: number | undefined): ListPrice {
  if (seconds !== undefined && Number.isFinite(seconds)) {
    const clamped = Math.min(Math.max(seconds, length.min), length.max)
    return { low: clamped, high: clamped }
  }
  return length.default === undefined
    ? { low: length.min, high: length.max }
    : { low: length.default, high: length.default }
}

function listPrice(pricing: FalVideoPricing, request: PricedVideoRequest): ListPrice {
  if (pricing.per === 'video') {
    return spanOf(
      pricedTiers(pricing.rates, pricing.defaultResolution, request.resolution).map(span)
    )
  }
  const seconds = pricedSeconds(pricing.seconds, request.seconds)
  if (pricing.per === 'second') {
    // Every model that takes the setting makes audio unless told not to.
    const audio = request.audio ?? true
    return spanOf(
      pricedTiers(pricing.rates, pricing.defaultResolution, request.resolution).map((rates) => {
        const rate = span(audio ? rates.audio : rates.silent)
        return { low: rate.low * seconds.low, high: rate.high * seconds.high }
      })
    )
  }
  return spanOf(
    pricedTiers(pricing.tiers, pricing.defaultResolution, request.resolution).map(
      ({ pixels, dollarsPerToken }) => {
        const tokens = (length: number) => Math.floor((pixels * (24 * length + 1)) / 1024)
        return {
          low: tokens(seconds.low) * dollarsPerToken,
          high: tokens(seconds.high) * dollarsPerToken,
        }
      }
    )
  )
}

export async function generateFalVideo(params: GenerateFalVideoParams): Promise<GeneratedVideo> {
  const model = params.model || DEFAULT_VIDEO_MODEL
  const config = VIDEO_MODELS[model]
  if (!config) {
    throw new Error(
      `Unknown video model: ${model}. Supported: ${Object.keys(VIDEO_MODELS).join(', ')}`
    )
  }

  const { apiKey, envVarName } = getFalApiKey()

  let endpoint = config.endpoint
  const input: Record<string, unknown> = { prompt: params.prompt }

  if (params.imageDataUri) {
    if (!config.i2vEndpoint) {
      throw new Error(
        `Image-to-video is not supported for model ${model}. Try veo-3.1, veo-3.1-fast, seedance-2.0, or kling-v3-pro.`
      )
    }
    endpoint = config.i2vEndpoint
    input.image_url = params.imageDataUri
  }

  const duration = formatDuration(config.durationFormat, params.duration)
  if (duration !== undefined) input.duration = duration
  if (config.supportsAspectRatio && params.aspectRatio) input.aspect_ratio = params.aspectRatio
  if (config.supportsResolution && params.resolution) input.resolution = params.resolution
  if (config.supportsGenerateAudio && params.generateAudio !== undefined) {
    input.generate_audio = params.generateAudio
  }
  if (config.supportsNegativePrompt && params.negativePrompt) {
    input.negative_prompt = params.negativePrompt
  }
  if (config.supportsPromptOptimizer && params.promptOptimizer !== undefined) {
    input.prompt_optimizer = params.promptOptimizer
  }

  const price = listPrice(config.pricing, {
    resolution: config.supportsResolution ? params.resolution : undefined,
    seconds: config.durationFormat ? params.duration : undefined,
    audio: config.supportsGenerateAudio ? params.generateAudio : undefined,
  })
  await params.holdCost?.(price.high)

  const { requestId, data } = await runFalQueue(
    endpoint,
    input,
    apiKey,
    { tool: 'generate_video', envVarName },
    params.signal
  )
  const cost = await recordFalCost(
    { apiKey, envVarName },
    endpoint,
    requestId,
    params.onCost,
    price.low
  )
  const url = extractFalMediaUrl(data, ['video', 'output'])
  if (!url) throw new Error('No video URL in Fal.ai response')

  const videoNode = isRecordLike(data.video) ? data.video : undefined
  const { buffer, contentType } = await downloadFalMedia(url, params.signal)

  return {
    buffer,
    contentType: contentType.startsWith('video/') ? contentType : 'video/mp4',
    width: getNumberProp(videoNode, 'width'),
    height: getNumberProp(videoNode, 'height'),
    model,
    endpoint,
    jobId: requestId,
    cost,
  }
}
