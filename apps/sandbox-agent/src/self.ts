import { existsSync } from 'node:fs'

/**
 * Helper modes the agent re-executes itself in, always as the sandbox user, named by the first
 * argument. An argument rather than an environment variable, so no `SIM_SANDBOX_*` variable ever
 * reaches a process the sandbox user can inspect.
 */
export const AGENT_MODES = { fileWorker: 'file-worker' } as const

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
