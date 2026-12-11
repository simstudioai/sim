import { join } from 'node:path'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'

const logger = createLogger('MicrophoneUse')

/** A process using a microphone. */
export interface MicrophoneUser {
  pid: number
  bundleId: string
}

interface MicrophoneUseBridge {
  start(callback: (users: MicrophoneUser[]) => void): boolean
  stop(): void
}

function isBridge(value: unknown): value is MicrophoneUseBridge {
  const candidate = value as Partial<MicrophoneUseBridge> | null
  return typeof candidate?.start === 'function' && typeof candidate.stop === 'function'
}

/**
 * Says which processes are using a microphone, from now until the returned function is called.
 * Where the native module cannot run, it says nothing and recording works without it.
 */
export function watchMicrophoneUse(onChange: (users: MicrophoneUser[]) => void): () => void {
  try {
    const bridge: unknown = require(join(__dirname, 'native', 'microphone-use.node'))
    if (!isBridge(bridge) || !bridge.start(onChange)) throw new Error('It did not start')
    return () => bridge.stop()
  } catch (error) {
    logger.warn('Calls will not be detected', { error: getErrorMessage(error) })
    return () => {}
  }
}
