import { existsSync } from 'node:fs'

/** Environment variable that starts the agent binary in a helper mode instead of serving. */
export const AGENT_MODE_ENV = 'SIM_SANDBOX_AGENT_MODE'

/** Helper modes the agent re-executes itself in, always as the sandbox user. */
export const AGENT_MODES = { verifyCli: 'verify-cli', fileWorker: 'file-worker' } as const

/** True when running as a `bun build --compile` binary rather than from source. */
export function isCompiledBinary(): boolean {
  return Bun.main.startsWith('/$bunfs/')
}

/**
 * The command that re-executes this program. On Linux it is `/proc/self/exe`, the image the
 * kernel actually loaded, so no path a user could replace is involved; elsewhere (development)
 * it falls back to `process.execPath`. A script run by `bun` also needs its entry path.
 */
export function selfCommand(): { file: string; args: string[] } {
  return {
    file: existsSync('/proc/self/exe') ? '/proc/self/exe' : process.execPath,
    args: isCompiledBinary() ? [] : [Bun.main],
  }
}
