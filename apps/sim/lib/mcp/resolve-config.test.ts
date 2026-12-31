import { environmentUtilsMockFns } from '@sim/testing/mocks/environment-utils.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EnvironmentResolutionSnapshot } from '@/lib/environment/utils'
import { findMissingMcpConfigEnvVars, resolveMcpConfigEnvVars } from '@/lib/mcp/resolve-config'

const mockGetEffectiveEnvironmentSnapshot =
  environmentUtilsMockFns.mockGetEffectiveEnvironmentSnapshot

const BASE_CONFIG = {
  id: 'server-1',
  name: 'Server',
  configuredBy: 'user-1',
  transport: 'streamable-http' as const,
  url: 'https://{{MCP_HOST}}/mcp',
  headers: {
    Authorization: 'Bearer {{MCP_TOKEN}}',
    'X-Direct': 'literal-secret',
  },
}

/** A stored snapshot whose personal secrets all belong to `userId`. */
const ownedBy = (
  userId: string,
  snapshot: Pick<EnvironmentResolutionSnapshot, 'personalEncrypted' | 'personalDecrypted'> &
    Partial<EnvironmentResolutionSnapshot>
) => ({
  workspaceUnredactedKeys: [],
  personalOwners: Object.fromEntries(
    Object.keys(snapshot.personalDecrypted).map((name) => [name, userId])
  ),
  ...snapshot,
})

const acting = (userId: string) => ({ userId, workspaceSecretsOnly: false })

describe('resolveMcpConfigEnvVars secret provenance', () => {
  beforeEach(() => {
    mockGetEffectiveEnvironmentSnapshot.mockResolvedValue(
      ownedBy('user-1', {
        personalEncrypted: {
          MCP_HOST: 'personal-host-encrypted',
          MCP_TOKEN: 'personal-token-encrypted',
          UNUSED: 'unused-encrypted',
        },
        workspaceEncrypted: { MCP_TOKEN: 'workspace-token-encrypted' },
        personalDecrypted: {
          MCP_HOST: 'api.example.com',
          MCP_TOKEN: 'personal-token',
          UNUSED: 'literal-secret',
        },
        workspaceDecrypted: { MCP_TOKEN: 'workspace-token' },
        conflicts: ['MCP_TOKEN'],
        decryptionFailures: [],
      })
    )
  })

  it('returns encrypted provenance only for successful {{NAME}} substitutions', async () => {
    const result = await resolveMcpConfigEnvVars(BASE_CONFIG, acting('user-1'), 'workspace-1')

    expect(result.config.url).toBe('https://api.example.com/mcp')
    expect(result.config.headers).toEqual({
      Authorization: 'Bearer workspace-token',
      'X-Direct': 'literal-secret',
    })
    expect(result.resolvedSecretTraceProvenance).toEqual({
      version: 1,
      complete: true,
      entries: [
        { name: 'MCP_HOST', encryptedValue: 'personal-host-encrypted' },
        { name: 'MCP_TOKEN', encryptedValue: 'workspace-token-encrypted' },
      ],
      scope: { userId: 'user-1', workspaceId: 'workspace-1' },
    })
    expect(JSON.stringify(result.resolvedSecretTraceProvenance)).not.toContain('workspace-token"')
    expect(JSON.stringify(result.resolvedSecretTraceProvenance)).not.toContain('literal-secret')
  })

  it('marks provenance incomplete when a resolved value has no encrypted catalog entry', async () => {
    mockGetEffectiveEnvironmentSnapshot.mockResolvedValue(
      ownedBy('user-1', {
        personalEncrypted: {},
        workspaceEncrypted: {},
        personalDecrypted: { MCP_HOST: 'api.example.com', MCP_TOKEN: 'token' },
        workspaceDecrypted: {},
        conflicts: [],
        decryptionFailures: [],
      })
    )

    const result = await resolveMcpConfigEnvVars(BASE_CONFIG, acting('user-1'), 'workspace-1')

    expect(result.resolvedSecretTraceProvenance).toEqual({
      version: 1,
      complete: false,
      entries: [],
      scope: { userId: 'user-1', workspaceId: 'workspace-1' },
    })
  })

  it('does not let an unused configured-secret failure affect invocation provenance', async () => {
    mockGetEffectiveEnvironmentSnapshot.mockResolvedValue(
      ownedBy('user-1', {
        personalEncrypted: {
          MCP_HOST: 'host-encrypted',
          MCP_TOKEN: 'token-encrypted',
          UNUSED: 'broken-encrypted',
        },
        workspaceEncrypted: {},
        personalDecrypted: {
          MCP_HOST: 'api.example.com',
          MCP_TOKEN: 'token',
          UNUSED: '',
        },
        workspaceDecrypted: {},
        conflicts: [],
        decryptionFailures: ['UNUSED'],
      })
    )

    const result = await resolveMcpConfigEnvVars(BASE_CONFIG, acting('user-1'), 'workspace-1')

    expect(result.resolvedSecretTraceProvenance.complete).toBe(true)
    expect(result.resolvedSecretTraceProvenance.entries).toHaveLength(2)
  })

  it('reports successful substitutions before strict missing-reference failure', async () => {
    const onProvenance = vi.fn()
    const config = {
      ...BASE_CONFIG,
      headers: {
        Authorization: 'Bearer {{MCP_TOKEN}}',
        'X-Missing': '{{NOT_CONFIGURED}}',
      },
    }

    await expect(
      resolveMcpConfigEnvVars(config, acting('user-1'), 'workspace-1', {
        onResolvedSecretTraceProvenance: onProvenance,
      })
    ).rejects.toThrow('NOT_CONFIGURED')

    expect(onProvenance).toHaveBeenCalledWith({
      version: 1,
      complete: true,
      entries: [
        { name: 'MCP_HOST', encryptedValue: 'personal-host-encrypted' },
        { name: 'MCP_TOKEN', encryptedValue: 'workspace-token-encrypted' },
      ],
      scope: { userId: 'user-1', workspaceId: 'workspace-1' },
    })
  })

  it('reports incomplete provenance when the Secrets catalog cannot be loaded', async () => {
    const onProvenance = vi.fn()
    mockGetEffectiveEnvironmentSnapshot.mockRejectedValueOnce(new Error('database unavailable'))

    const result = await resolveMcpConfigEnvVars(BASE_CONFIG, acting('user-1'), 'workspace-1', {
      onResolvedSecretTraceProvenance: onProvenance,
    })

    const expected = {
      version: 1 as const,
      complete: false,
      entries: [],
      scope: { userId: 'user-1', workspaceId: 'workspace-1' },
    }
    expect(result.resolvedSecretTraceProvenance).toEqual(expected)
    expect(onProvenance).toHaveBeenCalledWith(expected)
    expect(result.config).toEqual(BASE_CONFIG)
  })

  it('uses one atomic cached snapshot for runtime values and encrypted provenance', async () => {
    mockGetEffectiveEnvironmentSnapshot.mockResolvedValueOnce(
      ownedBy('user-1', {
        personalEncrypted: { MCP_HOST: 'old-host-ciphertext', MCP_TOKEN: 'old-token-ciphertext' },
        workspaceEncrypted: {},
        personalDecrypted: { MCP_HOST: 'old.example.com', MCP_TOKEN: 'old-token' },
        workspaceDecrypted: {},
        conflicts: [],
        decryptionFailures: [],
      })
    )

    const result = await resolveMcpConfigEnvVars(BASE_CONFIG, acting('user-1'), 'workspace-1')

    expect(mockGetEffectiveEnvironmentSnapshot).toHaveBeenCalledOnce()
    expect(mockGetEffectiveEnvironmentSnapshot).toHaveBeenCalledWith('user-1', 'workspace-1')
    expect(result.config).toMatchObject({
      url: 'https://old.example.com/mcp',
      headers: expect.objectContaining({ Authorization: 'Bearer old-token' }),
    })
    expect(result.resolvedSecretTraceProvenance.entries).toEqual([
      { name: 'MCP_HOST', encryptedValue: 'old-host-ciphertext' },
      { name: 'MCP_TOKEN', encryptedValue: 'old-token-ciphertext' },
    ])
  })
})

describe('findMissingMcpConfigEnvVars', () => {
  const OWN_CONFIG = { ...BASE_CONFIG, configuredBy: 'user-b' }

  it('names the variables this requester has no value for, without reading env for literal configs', async () => {
    mockGetEffectiveEnvironmentSnapshot.mockReset()
    mockGetEffectiveEnvironmentSnapshot.mockResolvedValue(
      ownedBy('user-b', {
        personalEncrypted: {},
        workspaceEncrypted: {},
        personalDecrypted: { MCP_HOST: 'api.example.com' },
        workspaceDecrypted: {},
        conflicts: [],
        decryptionFailures: [],
      })
    )

    expect(await findMissingMcpConfigEnvVars(OWN_CONFIG, acting('user-b'), 'workspace-1')).toEqual([
      'MCP_TOKEN',
    ])
    expect(
      await findMissingMcpConfigEnvVars(
        { ...OWN_CONFIG, url: 'https://api.example.com/mcp', headers: {} },
        acting('user-b'),
        'workspace-1'
      )
    ).toEqual([])
    expect(mockGetEffectiveEnvironmentSnapshot).toHaveBeenCalledTimes(1)
  })

  it('counts a variable that failed to decrypt as missing', async () => {
    mockGetEffectiveEnvironmentSnapshot.mockResolvedValue(
      ownedBy('user-b', {
        personalEncrypted: { MCP_HOST: 'host-encrypted', MCP_TOKEN: 'token-encrypted' },
        workspaceEncrypted: {},
        personalDecrypted: { MCP_HOST: 'api.example.com', MCP_TOKEN: '' },
        workspaceDecrypted: {},
        conflicts: [],
        decryptionFailures: ['MCP_TOKEN'],
      })
    )

    expect(await findMissingMcpConfigEnvVars(OWN_CONFIG, acting('user-b'), 'workspace-1')).toEqual([
      'MCP_TOKEN',
    ])
  })

  it('counts an intentionally empty value as present', async () => {
    mockGetEffectiveEnvironmentSnapshot.mockResolvedValue(
      ownedBy('user-b', {
        personalEncrypted: { MCP_PATH_PREFIX: 'prefix-encrypted' },
        workspaceEncrypted: {},
        personalDecrypted: { MCP_PATH_PREFIX: '' },
        workspaceDecrypted: {},
        conflicts: [],
        decryptionFailures: [],
      })
    )

    expect(
      await findMissingMcpConfigEnvVars(
        { ...OWN_CONFIG, url: 'https://example.com{{MCP_PATH_PREFIX}}/mcp', headers: {} },
        acting('user-b'),
        'workspace-1'
      )
    ).toEqual([])
  })
})
