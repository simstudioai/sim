/**
 * @vitest-environment node
 */
import { fileURLToPath } from 'node:url'
import type { BuildContext, BuildExtension, BuildLogger } from '@trigger.dev/build'
import { additionalPackages } from '@trigger.dev/build/extensions/core'
import { describe, expect, it, vi } from 'vitest'
import packageJson from '@/package.json'
import config from '@/trigger.config'

vi.unmock('@trigger.dev/sdk')

/** Runs the extensions' build-start step and returns the versions they add to the worker image. */
async function installedVersions(extensions: BuildExtension[]): Promise<Record<string, string>> {
  const dependencies: Record<string, string> = {}
  const context: Partial<BuildContext> = {
    target: 'deploy',
    addLayer: (layer) => {
      Object.assign(dependencies, layer.dependencies)
    },
    registerPlugin: () => {},
    resolvePath: async (name) => fileURLToPath(import.meta.resolve(name)),
    logger: { debug: () => {}, warn: () => {} } as BuildLogger,
  }
  for (const extension of extensions) await extension.onBuildStart?.(context as BuildContext)
  return dependencies
}

function unpinned(versions: Record<string, string>): string[] {
  return Object.keys(versions).filter((name) => !/^\d+\.\d+\.\d+/.test(versions[name]))
}

describe('Trigger.dev worker packages', () => {
  it('installs every additional package at a resolved version, never `latest`', async () => {
    const versions = await installedVersions(config.build?.extensions ?? [])

    expect(versions['@daytona/sdk']).toBe(packageJson.dependencies['@daytona/sdk'])
    expect(unpinned(versions)).toEqual([])
  })

  it('lists only externals whose version the CLI can read, since it bundles the rest', async () => {
    const external = config.build?.external ?? []
    const versions = await installedVersions([additionalPackages({ packages: external })])

    expect(Object.keys(versions)).toEqual(external)
    expect(unpinned(versions)).toEqual([])
  })
})
