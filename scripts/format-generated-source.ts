import { spawnSync } from 'node:child_process'
import { extname, join } from 'node:path'

const MAX_FORMATTED_SOURCE_BYTES = 16 * 1024 * 1024

/**
 * Formats generated source with `bun fmt` (bunfig.toml `[fmt]`, imports sorted), so a
 * generated file is a fixed point of `bun run format:check` and of the pre-commit hook.
 */
export function formatGeneratedSource(source: string, stdinFilePath: string, cwd: string): string {
  // bunfig.toml ignores the generated output dirs, and `bun fmt` returns an ignored
  // stdin unchanged — so declare a neutral path instead; formatting rules do not vary
  // by location, only ignores do. The caller's extension survives, because it is what
  // `bun fmt` parses the stdin as.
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
