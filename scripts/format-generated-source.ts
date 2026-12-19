import { spawnSync } from 'node:child_process'
import { extname, join } from 'node:path'

const MAX_FORMATTED_SOURCE_BYTES = 16 * 1024 * 1024

/**
 * Formats generated source with `bun fmt` (bunfig.toml `[fmt]`, imports sorted), so a
 * generated file is a fixed point of `bun run format:check` and of the pre-commit hook.
 */
export function formatGeneratedSource(source: string, stdinFilePath: string, cwd: string): string {
  // `bun fmt` returns stdin unchanged for an ignored path, and the generated output dirs are
  // ignored, so format under a neutral path that keeps the caller's extension.
  const neutralPath = join(
    cwd,
    'scripts',
    `.generated-format-buffer${extname(stdinFilePath) || '.ts'}`
  )
  const result = spawnSync(process.execPath, ['fmt', `--stdin-filepath=${neutralPath}`], {
    cwd,
    encoding: 'utf8',
    input: source,
    maxBuffer: MAX_FORMATTED_SOURCE_BYTES,
  })

  if (result.error || result.status !== 0) {
    throw new Error(
      `Failed to format generated source for ${neutralPath}:\n${
        result.error?.message || result.stderr || result.stdout || 'unknown error'
      }`
    )
  }

  if (source.trim() && !result.stdout.trim()) {
    throw new Error(`Formatter returned empty output for ${neutralPath}:\n${result.stderr}`)
  }

  return result.stdout
}
