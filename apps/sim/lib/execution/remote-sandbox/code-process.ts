import { generateShortId } from '@sim/utils/id'
import { CodeLanguage } from '@/lib/execution/languages'
import { processCodeFailure } from '@/lib/execution/remote-sandbox/code-failure'
import type {
  RunCommandOptions,
  SandboxCodeError,
  SandboxCodeResult,
  SandboxCommandResult,
  SandboxHandle,
} from '@/lib/execution/remote-sandbox/types'

/** The options {@link SandboxHandle.runCode} accepts. */
export type CodeRunOptions = Parameters<SandboxHandle['runCode']>[1]

/** The sandbox operations a code run needs, supplied by the provider adapter. */
interface CodeProcessIo {
  /** Writes a file relative to the sandbox user's home, the command's working directory. */
  writeFile(path: string, content: string): Promise<void>
  /**
   * Removes a file the run wrote. Omitted by a provider whose sandbox is discarded after this one
   * run, which takes the files with it.
   */
  removeFile?(path: string): Promise<void>
  /** Runs the launch command at most once, as the sandbox user, from its home directory. */
  run(command: string, options: RunCommandOptions): Promise<SandboxCommandResult>
}

const PYTHON_COMMAND = 'python3 "$SIM_CODE_PATH"'
const JAVASCRIPT_COMMAND =
  'set -e; if [ -n "$SIM_NODE_MODULES_PATH" ] && [ ! -e node_modules ]; then ln -s "$SIM_NODE_MODULES_PATH" node_modules; fi; node --require "$SIM_PRELOAD_PATH" "$SIM_CODE_PATH"'

/**
 * Runs code as a plain process: the source goes to a home-relative file (plus, for JavaScript, a
 * CommonJS preload that restores `require` and installs runtime bindings), and a shell command
 * starts `python3` or `node --require` on it. The result travels on stdout, and a failure is
 * parsed from the traceback by {@link processCodeFailure}. Every process-backed provider shares
 * this so `runCode` behaves the same whichever runs it. The files are removed afterwards whatever
 * the outcome, unless the provider supplies no `removeFile`.
 *
 * @param providerLimitError Reported in place of the traceback when the provider ended the run at
 *   its own lifetime cap (`providerFailure: 'provider_limit'`).
 */
export async function runCodeAsProcess(
  io: CodeProcessIo,
  language: CodeLanguage,
  code: string,
  options: CodeRunOptions,
  providerLimitError?: SandboxCodeError
): Promise<SandboxCodeResult> {
  const runId = generateShortId(12)
  const isPython = language === CodeLanguage.Python
  const codePath = `.sim-function-${runId}.${isPython ? 'py' : 'mjs'}`
  const preloadPath = `.sim-function-${runId}.cjs`

  try {
    await io.writeFile(codePath, code)
    if (!isPython) {
      const preload = ['global.require = require', options.javascriptPreload]
        .filter(Boolean)
        .join('\n')
      await io.writeFile(preloadPath, `${preload}\n`)
    }

    const result = await io.run(isPython ? PYTHON_COMMAND : JAVASCRIPT_COMMAND, {
      timeoutMs: options.timeoutMs,
      maxOutputBytes: options.maxOutputBytes,
      signal: options.signal,
      atMostOnce: true,
      verifyCli: options.verifyCli,
      outputDirectory: options.outputDirectory,
      envs: {
        ...options.envs,
        SIM_CODE_PATH: codePath,
        ...(!isPython
          ? {
              SIM_NODE_MODULES_PATH: options.envs?.NODE_PATH ?? '',
              SIM_PRELOAD_PATH: `./${preloadPath}`,
            }
          : {}),
      },
    })

    if (result.timedOut) {
      return { text: '', stdout: result.stdout, stderr: result.stderr, timedOut: true }
    }
    if (result.exitCode !== 0) {
      if (result.providerFailure === 'provider_limit' && providerLimitError) {
        return {
          text: '',
          stdout: result.stdout,
          stderr: result.stderr,
          error: providerLimitError,
          providerFailure: result.providerFailure,
        }
      }
      return processCodeFailure(result)
    }
    return {
      text: '',
      stdout: result.stdout,
      stderr: result.stderr,
      ...(result.outputListing ? { outputListing: result.outputListing } : {}),
    }
  } finally {
    const { removeFile } = io
    if (removeFile) {
      await Promise.all(
        (isPython ? [codePath] : [codePath, preloadPath]).map((path) =>
          removeFile(path).catch(() => {})
        )
      )
    }
  }
}
