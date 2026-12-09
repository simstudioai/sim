import { describe, expect, it } from 'vitest'
import {
  canonicalizeSandboxCliTools,
  MAX_SANDBOX_CLI_TOOLS,
  SANDBOX_CLI_TOOL_IDS,
  SANDBOX_CLI_TOOLS,
} from '@/lib/execution/remote-sandbox/cli-tools'
import { sandboxCliToolRecipes } from '@/lib/execution/remote-sandbox/cli-tools.server'

describe('sandbox CLI catalog', () => {
  const catalogRecipes = () => SANDBOX_CLI_TOOL_IDS.flatMap((id) => sandboxCliToolRecipes([id]))

  it('has one immutable integrity-checked recipe for every client-safe catalog entry', () => {
    const recipes = catalogRecipes()

    expect(recipes).toHaveLength(SANDBOX_CLI_TOOL_IDS.length)
    expect(recipes.length).toBeGreaterThanOrEqual(20)
    expect(Object.keys(SANDBOX_CLI_TOOLS)).toHaveLength(SANDBOX_CLI_TOOL_IDS.length)
    expect(recipes.map((recipe) => recipe.id)).toEqual(SANDBOX_CLI_TOOL_IDS)
    for (const [index, recipe] of recipes.entries()) {
      const catalogId = SANDBOX_CLI_TOOL_IDS[index]
      expect(recipe.id).toBe(catalogId)
      expect(SANDBOX_CLI_TOOLS[catalogId].id).toBe(catalogId)
      const toolName = recipe.id.slice(0, recipe.id.indexOf('@'))
      expect(recipe.id).toBe(`${toolName}@${recipe.version}-r${recipe.revision}`)
      expect(recipe.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(recipe.installCommand).toContain(recipe.sha256)
      expect(recipe.installCommand).toContain(recipe.artifactUrl)
      expect(recipe.installCommand).toContain('/opt/sim-cli')
      expect(recipe.cleanupCommand).not.toMatch(/[$*?`]/)
      for (const cleanupInstruction of recipe.cleanupCommand.split(' && ')) {
        expect(cleanupInstruction).toMatch(
          /^rm -(?:rf|f) '(?:\/opt\/sim-cli\/[a-z0-9-]+\/extract|\/tmp\/[A-Za-z0-9._+~-]+)'$/
        )
      }
      expect(recipe.artifactUrl).toMatch(/^https:\/\//)
      expect(recipe.artifactUrl.toLowerCase()).not.toContain('latest')
      expect(recipe.artifactUrl).toContain(recipe.version)
      expect(recipe.revision).toBeGreaterThan(0)
      expect(recipe.pathEntries.length).toBeGreaterThan(0)
      expect(recipe.pathEntries.every((entry) => entry.startsWith('/opt/sim-cli'))).toBe(true)
      expect(recipe.verificationCommands.length).toBeGreaterThan(0)
      for (const executable of recipe.executables) {
        expect(
          recipe.verificationCommands.some(
            (command) => command === executable || command.startsWith(`${executable} `)
          )
        ).toBe(true)
      }
    }
  })

  it('uses only allowlisted official artifact hosts and never package-manager installers', () => {
    const officialHosts = new Set([
      'awscli.amazonaws.com',
      'dl.k8s.io',
      'dl.min.io',
      'downloads.mongodb.com',
      'downloads.rclone.org',
      'get.helm.sh',
      'get.pulumi.com',
      'github.com',
      'gitlab.com',
      'packages.microsoft.com',
      'releases.hashicorp.com',
      'storage.googleapis.com',
    ])

    for (const recipe of catalogRecipes()) {
      expect(officialHosts.has(new URL(recipe.artifactUrl).hostname)).toBe(true)
      expect(recipe.installCommand).not.toMatch(/curl[^&|]*\|\s*(?:ba)?sh/)
      expect(recipe.installCommand).not.toContain('npm install')
      expect(recipe.installCommand).not.toContain('pip install')
    }
  })

  it('enforces the domain-level maximum after canonicalization', () => {
    expect(() =>
      canonicalizeSandboxCliTools(SANDBOX_CLI_TOOL_IDS.slice(0, MAX_SANDBOX_CLI_TOOLS + 1))
    ).toThrow(`at most ${MAX_SANDBOX_CLI_TOOLS}`)
    expect(
      canonicalizeSandboxCliTools(Array(MAX_SANDBOX_CLI_TOOLS + 1).fill(SANDBOX_CLI_TOOL_IDS[0]))
    ).toEqual([SANDBOX_CLI_TOOL_IDS[0]])
  })
})
