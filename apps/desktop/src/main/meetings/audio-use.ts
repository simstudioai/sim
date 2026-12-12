import { join } from 'node:path'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'

const logger = createLogger('AudioUse')

/** A process using a microphone, playing sound, or both. */
export interface AudioUser {
  pid: number
  bundleId: string
  input: boolean
  output: boolean
}

interface AudioUseBridge {
  start(callback: (users: AudioUser[]) => void): boolean
  stop(): void
}

function isBridge(value: unknown): value is AudioUseBridge {
  const candidate = value as Partial<AudioUseBridge> | null
  return typeof candidate?.start === 'function' && typeof candidate.stop === 'function'
}

/**
 * Says which processes are using sound, from now until the returned function is called.
 * Where the native module cannot run, it says nothing and recording works without it.
 */
export function watchAudioUse(onChange: (users: AudioUser[]) => void): () => void {
  try {
    const bridge: unknown = require(join(__dirname, 'native', 'audio-use.node'))
    if (!isBridge(bridge) || !bridge.start(onChange)) throw new Error('It did not start')
    return () => bridge.stop()
  } catch (error) {
    logger.warn('Calls will not be detected', { error: getErrorMessage(error) })
    return () => {}
  }
}
