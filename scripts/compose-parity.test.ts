import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Top-level service names, read from the two-space-indented keys under `services:`. */
function composeServices(file: string): string[] {
  const contents = readFileSync(join(repoRoot, file), 'utf8')
  return [...contents.matchAll(/^ {2}([a-z][a-z0-9-]*):$/gm)].map((match) => match[1])
}

/**
 * Prepares the uploads volume for images that do not create the directory; the local file builds
 * the app image, which does.
 */
const PRODUCTION_ONLY = new Set(['uploads-init'])

describe('docker-compose.local.yml', () => {
  it('runs every service the production file runs', () => {
    const local = new Set(composeServices('docker-compose.local.yml'))
    const missing = composeServices('docker-compose.prod.yml').filter(
      (service) => !PRODUCTION_ONLY.has(service) && !local.has(service)
    )
    expect(missing).toEqual([])
  })
})
