import { resolveTranscribeRegion } from '@sim/deployment-config/aws-region'
import { chosenSpeechProvider } from '@sim/deployment-config/speech-provider'
import { TRANSCRIBE_STREAMING_PORT, transcribeStreamingHost } from '@sim/speech-protocol/hosts'
import { CONSENT_BACKEND_URL } from '../../consent/constants'
import { getPostHogEdgeOrigin } from '../../posthog/host'
import { env, envBoolean, getEnv } from '../config/env'
import { isDev, isHosted, isReactGrabEnabled } from '../config/env-flags'

/**
 * Content Security Policy (CSP) configuration builder
 *
 * NOTE: This file is loaded by next.config.ts at build time, before @/ path
 * aliases are resolved. Do NOT import from ../utils/urls (which uses @/ imports).
 * Keep URL constants local to this file, or in a leaf module reachable by a
 * relative import that itself pulls in no `@/` paths (../../consent/constants,
 * ../../posthog/host).
 */

/** File responses select CSP at runtime; JSON and error responses retain the main policy. */
export const FILE_DELIVERY_CSP_PATH_PATTERN =
  '/(?:api/files/serve/.+|api/files/public/[^/]+/(?:content|inline)|api/projects/[^/]+/files/(?:inline|download|[^/]+/(?:content|artifact|export|versions/[^/]+/content))|api/workspaces/[^/]+/files/(?:inline|download|[^/]+/versions/[^/]+/content)|api/v2/projects/[^/]+/files/(?:bulk-download|[^/]+/(?:content|export|versions/[^/]+/content))|api/v2/files/(?:bulk-download|[^/]+(?:/versions/[^/]+/content)?))'

const DEFAULT_SOCKET_URL = 'http://localhost:3002'
const DEFAULT_OLLAMA_URL = 'http://localhost:11434'

function toWebSocketUrl(httpUrl: string): string {
  return httpUrl.replace('http://', 'ws://').replace('https://', 'wss://')
}

/**
 * Kept in sync with LOCALHOST_HOSTNAMES in ../utils/urls by hand: this module is
 * loaded by next.config.ts before `@/` aliases resolve, so it cannot import from
 * there (see the note above).
 */
const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

/** Mirrors getSocketUrl's localhost check — those origins fall back to DEFAULT_SOCKET_URL. */
function isLocalhostUrl(url: string): boolean {
  if (!url) return false
  try {
    return LOCALHOST_HOSTNAMES.has(new URL(url).hostname)
  } catch {
    return false
  }
}

const IPV4_HOSTNAME = /^\d{1,3}(\.\d{1,3}){3}$/

/**
 * Origins the browser PUTs presigned uploads to for a custom `S3_ENDPOINT`. The
 * endpoint origin itself is always allowed: the S3 SDK falls back to path-style
 * for IP hosts and bucket names that aren't DNS-safe even without
 * `S3_FORCE_PATH_STYLE`. Virtual-hosted addressing also needs the bucket
 * subdomains, which a `*.` source matches (never the bare host). Ports are kept
 * because a host-source without one only matches the scheme's default port.
 */
function getS3EndpointSources(
  endpoint: string | undefined,
  forcePathStyle: string | undefined
): string[] {
  if (!endpoint) return []
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return []
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return []
  const origin = `${url.protocol}//${url.host}`
  const isIpHost = IPV4_HOSTNAME.test(url.hostname) || url.hostname.startsWith('[')
  if (envBoolean(forcePathStyle) || isIpHost) return [origin]
  return [origin, `${url.protocol}//*.${url.host}`]
}

/**
 * The speech-to-text provider the browser streams to itself, when the deployment chose one that
 * is reached that way: OpenAI, or Amazon Transcribe in its Region (nothing for a Region that is no
 * Region name). ElevenLabs is always allowed, being the default.
 */
function getSpeechProviderSources(settings: {
  SPEECH_TO_TEXT_PROVIDER?: string
  AWS_TRANSCRIBE_REGION?: string
  AWS_BEDROCK_REGION?: string
  AWS_REGION?: string
}): string[] {
  const provider = chosenSpeechProvider(settings.SPEECH_TO_TEXT_PROVIDER)
  if (provider === 'openai') return ['wss://api.openai.com']
  if (provider !== 'aws-transcribe') return []
  const host = transcribeStreamingHost(resolveTranscribeRegion(settings))
  return host ? [`wss://${host}:${TRANSCRIBE_STREAMING_PORT}`] : []
}

interface CSPDirectives {
  'default-src'?: string[]
  'script-src'?: string[]
  'style-src'?: string[]
  'img-src'?: string[]
  'media-src'?: string[]
  'font-src'?: string[]
  'connect-src'?: string[]
  'worker-src'?: string[]
  'frame-src'?: string[]
  'frame-ancestors'?: string[]
  'form-action'?: string[]
  'base-uri'?: string[]
  'object-src'?: string[]
}

/**
 * Static CSP sources shared between build-time and runtime.
 * Add new domains here — both paths pick them up automatically.
 */
const STATIC_SCRIPT_SRC = [
  "'self'",
  "'unsafe-inline'",
  // Compiles WebAssembly and nothing else (no JS eval): the code editor's highlighter is Wasm.
  "'wasm-unsafe-eval'",
  ...(isDev ? ["'unsafe-eval'"] : []),
  'https://*.google.com',
  'https://apis.google.com',
  'https://challenges.cloudflare.com',
  ...(isReactGrabEnabled ? ['https://unpkg.com'] : []),
  ...(isHosted
    ? [
        'https://www.googletagmanager.com',
        'https://www.google-analytics.com',
        // Google Ads conversion tag — gtag.js pulls conversion_async.js from
        // googleadservices and the remarketing tag from googleads.doubleclick
        'https://www.googleadservices.com',
        'https://googleads.g.doubleclick.net',
        'https://analytics.ahrefs.com',
      ]
    : []),
] as const

const STATIC_IMG_SRC = ["'self'", 'data:', 'blob:', 'https:'] as const

const STATIC_CONNECT_SRC = [
  "'self'",
  'https://api.browser-use.com',
  'https://api.elevenlabs.io',
  'wss://api.elevenlabs.io',
  'https://api.exa.ai',
  'https://api.firecrawl.dev',
  'https://*.googleapis.com',
  'https://*.amazonaws.com',
  'https://*.s3.amazonaws.com',
  'https://*.blob.core.windows.net',
  'https://*.atlassian.com',
  'https://*.supabase.co',
  'https://api.github.com',
  'https://github.com/*',
  'https://status.sim.ai',
  'https://challenges.cloudflare.com',
  ...(isReactGrabEnabled ? ['https://www.react-grab.com'] : []),
  ...(isDev ? ['ws://localhost:4722'] : []),
  ...(isHosted
    ? [
        // Blocked here, the consent runtime silently falls back to an offline
        // policy and the banner shows to every visitor worldwide.
        CONSENT_BACKEND_URL,
        'https://www.googletagmanager.com',
        'https://*.google-analytics.com',
        'https://*.analytics.google.com',
        'https://analytics.google.com',
        'https://www.google.com',
        'https://analytics.ahrefs.com',
        'https://*.g.doubleclick.net',
        // Google Ads conversion tag — conversion beacons
        'https://www.googleadservices.com',
      ]
    : []),
] as const

const STATIC_FRAME_SRC = [
  "'self'",
  'blob:',
  'https://challenges.cloudflare.com',
  'https://drive.google.com',
  'https://docs.google.com',
  'https://*.google.com',
  // Google Ads conversion tag — the conversion linker writes its cookie from
  // a hidden iframe on these origins; without them the ping still fires but
  // cross-domain click attribution silently drops. Hosted-only, like the
  // script-src and connect-src entries: the consent provider that loads the
  // tag never mounts off hosted, so nothing self-hosted can frame these.
  ...(isHosted ? ['https://td.doubleclick.net', 'https://www.googleadservices.com'] : []),
  'https://www.youtube.com',
  'https://player.vimeo.com',
  'https://www.dailymotion.com',
  'https://player.twitch.tv',
  'https://clips.twitch.tv',
  'https://streamable.com',
  'https://fast.wistia.net',
  'https://www.tiktok.com',
  'https://w.soundcloud.com',
  'https://open.spotify.com',
  'https://embed.music.apple.com',
  'https://www.loom.com',
  'https://www.facebook.com',
  'https://www.instagram.com',
  'https://platform.twitter.com',
  'https://rumble.com',
  'https://play.vidyard.com',
  'https://iframe.cloudflarestream.com',
  'https://www.mixcloud.com',
  'https://tenor.com',
  'https://giphy.com',
] as const

// Build-time CSP directives (for next.config.ts)
const buildTimeCSPDirectives: CSPDirectives = {
  'default-src': ["'self'"],
  'script-src': [...STATIC_SCRIPT_SRC],
  'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],

  'img-src': [...STATIC_IMG_SRC],

  'media-src': ["'self'", 'blob:'],
  'worker-src': ["'self'", 'blob:'],
  'font-src': ["'self'", 'https://fonts.gstatic.com'],

  'connect-src': [
    ...STATIC_CONNECT_SRC,
    env.NEXT_PUBLIC_APP_URL || '',
    ...(env.OLLAMA_URL ? [env.OLLAMA_URL] : isDev ? [DEFAULT_OLLAMA_URL] : []),
    ...(env.NEXT_PUBLIC_SOCKET_URL
      ? [env.NEXT_PUBLIC_SOCKET_URL, toWebSocketUrl(env.NEXT_PUBLIC_SOCKET_URL)]
      : isDev
        ? [DEFAULT_SOCKET_URL, toWebSocketUrl(DEFAULT_SOCKET_URL)]
        : []),
    ...getS3EndpointSources(env.S3_ENDPOINT, env.S3_FORCE_PATH_STYLE),
    ...getSpeechProviderSources(env),
  ],

  'frame-src': [...STATIC_FRAME_SRC],
  'frame-ancestors': ["'self'"],
  'form-action': ["'self'"],
  'base-uri': ["'self'"],
  'object-src': ["'none'"],
}

/**
 * Build CSP string from directives object
 */
export function buildCSPString(directives: CSPDirectives): string {
  return Object.entries(directives)
    .map(([directive, sources]) => {
      if (!sources || sources.length === 0) return ''
      const validSources = sources.filter((source: string) => source && source.trim() !== '')
      if (validSources.length === 0) return ''
      return `${directive} ${validSources.join(' ')}`
    })
    .filter(Boolean)
    .join('; ')
}

/**
 * Generate runtime CSP header with dynamic environment variables.
 * Composes from the same STATIC_* constants as buildTimeCSPDirectives,
 * but resolves env vars at request time via getEnv() to fix Docker
 * deployments where build-time values may be stale placeholders.
 */
export function generateRuntimeCSP(frameAncestors?: string[]): string {
  return buildCSPString(runtimeCSPDirectives(frameAncestors))
}

function runtimeCSPDirectives(frameAncestors?: string[]): CSPDirectives {
  const appUrl = getEnv('NEXT_PUBLIC_APP_URL') || ''

  // Must permit whatever getSocketUrl() actually connects to, or the browser
  // blocks the handshake and Socket.IO retries forever. That helper falls back
  // to DEFAULT_SOCKET_URL whenever the page is served from localhost — which
  // includes a production build (docker compose sets NODE_ENV=production), so
  // keying this on isDev alone left the bundled stack with a CSP that forbade
  // its own realtime port. A non-localhost origin still resolves to the page
  // origin, which appUrl already covers, so nothing is loosened there.
  const socketUrl =
    getEnv('NEXT_PUBLIC_SOCKET_URL') || (isDev || isLocalhostUrl(appUrl) ? DEFAULT_SOCKET_URL : '')
  const socketWsUrl = socketUrl ? toWebSocketUrl(socketUrl) : ''
  const ollamaUrl = getEnv('OLLAMA_URL') || (isDev ? DEFAULT_OLLAMA_URL : '')

  const s3EndpointSources = getS3EndpointSources(
    getEnv('S3_ENDPOINT'),
    getEnv('S3_FORCE_PATH_STYLE')
  )
  // posthog-js sends to the PostHog edge and loads its lazy scripts (session recorder, remote
  // config) from it. Runtime only: the image is built once for every deployment.
  const postHogEdgeOrigin = getPostHogEdgeOrigin(getEnv('NEXT_PUBLIC_POSTHOG_HOST'))
  const postHogEdgeSources = postHogEdgeOrigin ? [postHogEdgeOrigin] : []

  return {
    ...buildTimeCSPDirectives,

    ...(frameAncestors
      ? { 'frame-ancestors': frameAncestors.length > 0 ? frameAncestors : ["'none'"] }
      : {}),

    'script-src': [...STATIC_SCRIPT_SRC, ...postHogEdgeSources],
    'img-src': [...STATIC_IMG_SRC],

    'connect-src': [
      ...STATIC_CONNECT_SRC,
      appUrl,
      ollamaUrl,
      socketUrl,
      socketWsUrl,
      ...s3EndpointSources,
      ...getSpeechProviderSources({
        SPEECH_TO_TEXT_PROVIDER: getEnv('SPEECH_TO_TEXT_PROVIDER'),
        AWS_TRANSCRIBE_REGION: getEnv('AWS_TRANSCRIBE_REGION'),
        AWS_BEDROCK_REGION: getEnv('AWS_BEDROCK_REGION'),
        AWS_REGION: getEnv('AWS_REGION'),
      }),
      ...postHogEdgeSources,
    ],
  }
}

/**
 * Get the main CSP policy string (build-time)
 */
export function getMainCSPPolicy(): string {
  return buildCSPString(buildTimeCSPDirectives)
}

/**
 * CSP for embeddable chat pages, set by the proxy: open to framing from anywhere, with Microsoft
 * Office.js sources so the page can serve as an Office (Excel/Word/Outlook) add-in surface when
 * loaded with `?embed=office`.
 */
export function generateRuntimeChatEmbedCSP(): string {
  const directives = runtimeCSPDirectives()
  return buildCSPString({
    ...directives,
    'script-src': [...(directives['script-src'] ?? []), 'https://appsforoffice.microsoft.com'],
    'connect-src': [...(directives['connect-src'] ?? []), 'https://appsforoffice.microsoft.com'],
    'frame-ancestors': ['*'],
  })
}
