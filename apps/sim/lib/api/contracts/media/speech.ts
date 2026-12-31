import { z } from 'zod'
import { resourceOwnerSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'

const wssUrl = z.string().startsWith('wss://')
/** How long the session may stay open; open another before it ends. */
const maxDurationMs = z.number().int().positive()

/**
 * A speech-to-text session as `@sim/speech-protocol` opens it. Complete, and usable once: the
 * client adds nothing to it.
 */
export const speechSessionSchema = z.discriminatedUnion('protocol', [
  z.object({
    protocol: z.literal('elevenlabs-realtime'),
    url: wssUrl,
    sampleRate: z.literal(16_000),
    maxDurationMs,
    /**
     * The token alone, for dictation in a tab still running the bundle from before sessions,
     * which reads only this. Remove one release after it shipped.
     */
    token: z.string().optional(),
  }),
  z.object({
    protocol: z.literal('openai-realtime'),
    url: wssUrl,
    /** Carry the ephemeral key, which a browser WebSocket cannot send as a header. */
    subprotocols: z.array(z.string().min(1)).min(1),
    sampleRate: z.literal(24_000),
    maxDurationMs,
  }),
  z.object({
    protocol: z.literal('aws-transcribe'),
    url: wssUrl,
    sampleRate: z.literal(16_000),
    maxDurationMs,
  }),
])

/**
 * The speech protocols a client speaks; absent from clients that speak ElevenLabs' only. Names
 * this server does not know are kept and ignored, so a newer client still gets a session.
 */
export const speechProtocolsSchema = z.array(z.string().min(1).max(64)).max(16).optional()

export const speechTokenContract = defineRouteContract({
  method: 'POST',
  path: '/api/speech/token',
  body: resourceOwnerSchema.safeExtend({ protocols: speechProtocolsSchema }),
  response: { mode: 'json', schema: speechSessionSchema },
})
