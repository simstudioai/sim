'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { createLogger } from '@sim/logger'
import {
  connectSpeech,
  floatTo16BitPCM,
  SPEECH_INPUT_SAMPLE_RATE,
  SPEECH_PROTOCOLS,
  type SpeechConnection,
  type SpeechSession,
} from '@sim/speech-protocol'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import { speechTokenContract } from '@/lib/api/contracts/media/speech'
import { isAdminRaisedScope } from '@/lib/billing/limit-scope'
import { CHUNK_SEND_INTERVAL_MS } from '@/lib/speech/config'
import { useVoiceSettings } from '@/hooks/queries/voice'

const logger = createLogger('useSpeechToText')

/**
 * Why a session could not start. `microphone-blocked` is the recoverable one —
 * the user has to grant access outside the app (OS privacy settings on the
 * desktop shell, the site permission prompt in a browser) before retrying.
 */
export type SpeechToTextError = 'microphone-blocked' | 'microphone-unavailable' | 'start-failed'

/**
 * Maps a `getUserMedia` rejection onto {@link SpeechToTextError}. Anything that
 * is not a recognized capture failure — a session request, the provider handshake —
 * falls through to the generic case.
 */
function classifyStartError(error: unknown): SpeechToTextError {
  const name = (error as { name?: string } | null)?.name
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return 'microphone-blocked'
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'microphone-unavailable'
  }
  return 'start-failed'
}

interface UseSpeechToTextProps {
  onTranscript: (text: string) => void
  /**
   * Called on a 402 from the token endpoint, with the server's limit message and
   * whether only an admin can raise the limit (a per-member cap or a workspace credit budget).
   */
  onUsageLimitExceeded?: (message?: string, adminMustRaise?: boolean) => void
  /** Called when a session fails to start, so the click is never a silent no-op. */
  onError?: (error: SpeechToTextError) => void
  /** Attributes the voice-input cost to this workspace for per-member usage. */
  workspaceId?: string
  /** Attributes organization chat and search voice input to the organization. */
  organizationId?: string
}

interface UseSpeechToTextReturn {
  isListening: boolean
  isSupported: boolean
  /** Live input levels, filled in place while listening; the array identity never changes. */
  audioLevels: Float32Array
  toggleListening: () => void
  resetTranscript: () => void
}

const AUDIO_LEVEL_COUNT = 5
const AUDIO_LEVEL_GAIN = 8
const AUDIO_LEVEL_SMOOTHING = 0.55

function updateAudioLevels(input: Float32Array, levels: Float32Array): void {
  const samplesPerLevel = Math.floor(input.length / levels.length)

  for (let levelIndex = 0; levelIndex < levels.length; levelIndex++) {
    const start = levelIndex * samplesPerLevel
    const end = levelIndex === levels.length - 1 ? input.length : start + samplesPerLevel
    let sumOfSquares = 0

    for (let sampleIndex = start; sampleIndex < end; sampleIndex++) {
      const sample = input[sampleIndex]
      sumOfSquares += sample * sample
    }

    const rms = Math.sqrt(sumOfSquares / Math.max(1, end - start))
    const normalizedLevel = Math.min(1, rms * AUDIO_LEVEL_GAIN)
    levels[levelIndex] =
      levels[levelIndex] * AUDIO_LEVEL_SMOOTHING + normalizedLevel * (1 - AUDIO_LEVEL_SMOOTHING)
  }
}

export function useSpeechToText({
  onTranscript,
  onUsageLimitExceeded,
  onError,
  workspaceId,
  organizationId,
}: UseSpeechToTextProps): UseSpeechToTextReturn {
  const [isListening, setIsListening] = useState(false)
  const documentPolicy =
    typeof document === 'undefined'
      ? undefined
      : (document as Document & { featurePolicy?: { allowsFeature: (feature: string) => boolean } })
          .featurePolicy
  /**
   * Gate the capability request on the browser APIs streaming needs, so clients
   * that could not use STT anyway never issue it.
   */
  const browserSupportsAudioCapture =
    typeof window !== 'undefined' &&
    typeof AudioContext !== 'undefined' &&
    typeof WebSocket !== 'undefined' &&
    typeof navigator?.mediaDevices?.getUserMedia === 'function' &&
    (documentPolicy?.allowsFeature('microphone') ?? true)

  const { data: sttAvailable } = useVoiceSettings({ enabled: browserSupportsAudioCapture })
  const isSupported = browserSupportsAudioCapture && sttAvailable === true

  const onTranscriptRef = useRef(onTranscript)
  const onUsageLimitExceededRef = useRef(onUsageLimitExceeded)
  const onErrorRef = useRef(onError)
  const workspaceIdRef = useRef(workspaceId)
  const organizationIdRef = useRef(organizationId)
  const mountedRef = useRef(true)
  const startingRef = useRef(false)
  const generationRef = useRef(0)

  const connectionRef = useRef<SpeechConnection | null>(null)
  /** Gives up on a connection still opening, which closing it does not report. */
  const cancelConnectRef = useRef<(() => void) | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const processorRef = useRef<ScriptProcessorNode | null>(null)
  const levelsRef = useRef<Float32Array | null>(null)
  const audioLevels = (levelsRef.current ??= new Float32Array(AUDIO_LEVEL_COUNT))

  const pcmBufferRef = useRef<Float32Array[]>([])
  const sendIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const sessionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stopStreamingRef = useRef<() => void>(() => {})
  const committedTextRef = useRef('')

  onTranscriptRef.current = onTranscript
  onUsageLimitExceededRef.current = onUsageLimitExceeded
  onErrorRef.current = onError
  workspaceIdRef.current = workspaceId
  organizationIdRef.current = organizationId

  const flushAudioBuffer = useCallback(() => {
    const connection = connectionRef.current
    if (!connection) return

    const chunks = pcmBufferRef.current
    if (chunks.length === 0) return
    pcmBufferRef.current = []

    let totalLength = 0
    for (const chunk of chunks) totalLength += chunk.length
    const pcm = new Int16Array(totalLength)
    let offset = 0
    for (const chunk of chunks) {
      floatTo16BitPCM(chunk, pcm, offset)
      offset += chunk.length
    }

    connection.sendAudio(pcm)
  }, [])

  const cleanup = useCallback(() => {
    if (sessionTimerRef.current) {
      clearTimeout(sessionTimerRef.current)
      sessionTimerRef.current = null
    }

    if (sendIntervalRef.current) {
      clearInterval(sendIntervalRef.current)
      sendIntervalRef.current = null
    }

    if (processorRef.current) {
      processorRef.current.disconnect()
      processorRef.current = null
    }

    if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
      audioContextRef.current.close().catch(() => {})
      audioContextRef.current = null
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop())
      streamRef.current = null
    }

    cancelConnectRef.current?.()
    cancelConnectRef.current = null
    connectionRef.current?.close()
    connectionRef.current = null

    pcmBufferRef.current = []
    audioLevels.fill(0)
  }, [])

  const startStreaming = useCallback(async () => {
    if (startingRef.current) return false
    startingRef.current = true
    const generation = ++generationRef.current
    setIsListening(true)

    try {
      // The microphone first: a permission prompt may take longer than a session's credential lasts.
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
          sampleRate: SPEECH_INPUT_SAMPLE_RATE,
        },
      })
      const release = () => stream.getTracks().forEach((track) => track.stop())
      if (generation !== generationRef.current) {
        release()
        return false
      }
      streamRef.current = stream

      let session: SpeechSession
      try {
        session = await requestJson(speechTokenContract, {
          body: {
            ...(organizationIdRef.current
              ? { organizationId: organizationIdRef.current }
              : { workspaceId: workspaceIdRef.current }),
            protocols: [...SPEECH_PROTOCOLS],
          },
        })
      } catch (err) {
        if (generation !== generationRef.current) {
          release()
          return false
        }
        if (isApiClientError(err) && err.status === 402) {
          cleanup()
          setIsListening(false)
          onUsageLimitExceededRef.current?.(
            err.message,
            isAdminRaisedScope((err.body as { scope?: string } | null)?.scope)
          )
          return false
        }
        throw err instanceof Error ? err : new Error('Failed to get a speech session')
      }
      if (generation !== generationRef.current) {
        release()
        return false
      }

      sessionTimerRef.current = setTimeout(() => {
        logger.info('Voice input session reached max duration, stopping')
        stopStreamingRef.current()
      }, session.maxDurationMs)

      committedTextRef.current = ''
      let ready = false
      let connection: SpeechConnection | null = null
      await new Promise<void>((resolve, reject) => {
        cancelConnectRef.current = () => reject(new Error('Voice connection was cancelled'))
        connection = connectSpeech(session, {
          onReady: () => {
            ready = true
            resolve()
          },
          onPartial: (text) => {
            if (generation !== generationRef.current || !mountedRef.current) return
            const committed = committedTextRef.current
            onTranscriptRef.current(committed ? `${committed} ${text}` : text)
          },
          onSegment: ({ text }) => {
            if (generation !== generationRef.current || !text) return
            const committed = committedTextRef.current
            committedTextRef.current = committed ? `${committed} ${text}` : text
            if (mountedRef.current) onTranscriptRef.current(committedTextRef.current)
          },
          onClosed: () => {
            if (!ready) {
              reject(new Error('Voice connection closed before it was ready'))
              return
            }
            if (connectionRef.current !== connection || generation !== generationRef.current) {
              return
            }
            logger.warn('Voice connection closed by the speech-to-text service')
            if (mountedRef.current) setIsListening(false)
            cleanup()
          },
        })
        connectionRef.current = connection
      })
      cancelConnectRef.current = null

      if (generation !== generationRef.current) {
        connectionRef.current?.close()
        stream.getTracks().forEach((track) => track.stop())
        return false
      }

      const audioContext = new AudioContext({ sampleRate: SPEECH_INPUT_SAMPLE_RATE })
      audioContextRef.current = audioContext

      const source = audioContext.createMediaStreamSource(stream)
      const processor = audioContext.createScriptProcessor(4096, 1, 1)
      processorRef.current = processor

      processor.onaudioprocess = (e) => {
        const input = e.inputBuffer.getChannelData(0)
        updateAudioLevels(input, audioLevels)
        pcmBufferRef.current.push(new Float32Array(input))
      }

      source.connect(processor)
      processor.connect(audioContext.destination)

      sendIntervalRef.current = setInterval(flushAudioBuffer, CHUNK_SEND_INTERVAL_MS)

      return true
    } catch (error) {
      if (generation !== generationRef.current) return false
      logger.error('Failed to start speech streaming', error)
      cleanup()
      if (mountedRef.current) {
        setIsListening(false)
        onErrorRef.current?.(classifyStartError(error))
      }
      return false
    } finally {
      if (generation === generationRef.current) startingRef.current = false
    }
  }, [cleanup, flushAudioBuffer])

  const stopStreaming = useCallback(() => {
    if (startingRef.current) {
      generationRef.current++
      startingRef.current = false
      cleanup()
      setIsListening(false)
      return
    }

    if (sessionTimerRef.current) {
      clearTimeout(sessionTimerRef.current)
      sessionTimerRef.current = null
    }

    flushAudioBuffer()
    connectionRef.current?.end()

    if (sendIntervalRef.current) {
      clearInterval(sendIntervalRef.current)
      sendIntervalRef.current = null
    }

    if (processorRef.current) {
      processorRef.current.disconnect()
      processorRef.current = null
    }

    if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
      audioContextRef.current.close().catch(() => {})
      audioContextRef.current = null
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop())
      streamRef.current = null
    }

    audioLevels.fill(0)

    // The last words arrive after `end()`, so the connection stays open a moment for them.
    const connectionToClose = connectionRef.current
    connectionRef.current = null
    if (connectionToClose) setTimeout(() => connectionToClose.close(), 2000)

    setIsListening(false)
  }, [cleanup, flushAudioBuffer])

  stopStreamingRef.current = stopStreaming

  const resetTranscript = useCallback(() => {
    generationRef.current++
    startingRef.current = false
    cleanup()
    setIsListening(false)
    committedTextRef.current = ''
  }, [cleanup])

  const toggleListening = useCallback(() => {
    if (startingRef.current || isListening) {
      stopStreaming()
    } else {
      startStreaming()
    }
  }, [isListening, startStreaming, stopStreaming])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      generationRef.current++
      startingRef.current = false
      cleanup()
    }
  }, [cleanup])

  return {
    isListening,
    isSupported,
    audioLevels,
    toggleListening,
    resetTranscript,
  }
}
