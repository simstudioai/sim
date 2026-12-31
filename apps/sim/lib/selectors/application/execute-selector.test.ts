import { permissionGroupScopeMock, permissionGroupScopeMockFns } from '@sim/testing'
import {
  createDelegatedPrincipal,
  createSessionPrincipal,
} from '@sim/testing/factories/principal.factory'
import { auditMock } from '@sim/testing/mocks/audit.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import {
  organizationAuthorizationMock,
  organizationAuthorizationMockFns,
} from '@sim/testing/mocks/organization-authorization.mock'
import {
  selectorCredentialsMock,
  selectorCredentialsMockFns,
} from '@sim/testing/mocks/selector-credentials.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  events: [] as string[],
  executeAttachment: vi.fn(),
  getAttachment: vi.fn(),
  recordCredentialAccess: vi.fn(),
  resolveReferences: vi.fn(),
  resolveScope: vi.fn(),
  sanitize: vi.fn(),
}))

vi.mock('@/lib/core/application/organization-authorization', () => organizationAuthorizationMock)

vi.mock('@sim/audit', () => auditMock)

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)

vi.mock('@/lib/selectors/application/resolve-scope', () => ({
  resolveSelectorApplicationContext: hoisted.resolveScope,
}))

vi.mock('@/lib/oauth/token-resolution', () => ({
  recordCredentialAccess: hoisted.recordCredentialAccess,
}))

vi.mock('@/lib/selectors/server/credentials', () => selectorCredentialsMock)

vi.mock('@/lib/selectors/server/references', () => ({
  resolveSelectorReferences: hoisted.resolveReferences,
}))

vi.mock('@/lib/selectors/server/registry', () => ({
  getServerSelectorAttachment: hoisted.getAttachment,
}))

vi.mock('@/lib/selectors/server/sanitize', () => ({
  sanitizeSelectorResult: hoisted.sanitize,
}))

vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)

const mockResolvePermissionGroupConfig =
  permissionGroupScopeMockFns.mockResolvePermissionGroupConfig

import { OutboundRoutingError } from '@/lib/core/network/routing'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { IntegrationNotAllowedError } from '@/lib/permission-groups/permission-check'
import { executeSelector } from '@/lib/selectors/application/execute-selector'
import { SELECTOR_DELEGATION_AUDIENCE } from '@/lib/selectors/application/operations'
import { getSelectorManifestEntry } from '@/lib/selectors/manifest'
import {
  SelectorConnectionUnavailableError,
  SelectorContextUnavailableError,
  SelectorOptionsUnavailableError,
} from '@/lib/selectors/server/errors'
import type { ExecuteServerSelectorArgs } from '@/lib/selectors/server/types'

const mocks = {
  logger: getMockLogger('ExecuteSelector'),
  resolvePermission: workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission,
  ...hoisted,
  authorizeCredential: selectorCredentialsMockFns.mockAuthorizeSelectorCredential,
  requireOrganizationMembership: organizationAuthorizationMockFns.mockRequireOrganizationMembership,
}

const principal = createSessionPrincipal()
const scope = { kind: 'workspace' as const, workspaceId: 'workspace-1' }

function execute(inputOverrides: Record<string, unknown> = {}) {
  return executeSelector.execute({
    principal,
    input: {
      selectorKey: 'gmail.labels',
      scope,
      context: { oauthCredential: '{{GMAIL_CREDENTIAL_ID}}' },
      request: { kind: 'list' as const },
      ...inputOverrides,
    },
  })
}

describe('executeSelector', () => {
  beforeEach(() => {
    mocks.events.length = 0
    mocks.resolveScope.mockImplementation(async () => {
      mocks.events.push('canonical-scope')
      return {
        workspaceId: 'workspace-1',
        workspaceOrganizationId: null,
        allowPersonalApiKeys: true,
        selectorKey: 'gmail.labels',
        selectorManifest: getSelectorManifestEntry('gmail.labels'),
        selectorScope: scope,
      }
    })
    mocks.resolvePermission.mockImplementation(async () => {
      mocks.events.push('workspace-authorization')
      return 'read'
    })
    mocks.resolveReferences.mockImplementation(async () => {
      mocks.events.push('reference-resolution')
      return {
        context: { oauthCredential: 'credential-1' },
        request: { kind: 'list' },
        references: new Map(),
      }
    })
    mocks.authorizeCredential.mockImplementation(async () => {
      mocks.events.push('credential-authorization')
      return { suppliedId: 'credential-1' }
    })
    mocks.executeAttachment.mockImplementation(async () => {
      mocks.events.push('provider-execution')
      return { kind: 'list', items: [{ id: 'label-1', label: 'Inbox' }] }
    })
    mocks.getAttachment.mockReturnValue({
      destination: 'fixed',
      credential: { kind: 'stored', field: 'oauthCredential', serviceIds: ['gmail'] },
      execute: mocks.executeAttachment,
    })
    mocks.sanitize.mockImplementation((result) => {
      mocks.events.push('sanitization')
      return result
    })
    mockResolvePermissionGroupConfig.mockResolvedValue(null)
  })

  it('authorizes canonical scope before references, credentials, and provider execution', async () => {
    await expect(execute()).resolves.toEqual({
      kind: 'list',
      items: [{ id: 'label-1', label: 'Inbox' }],
    })

    expect(mocks.events).toEqual([
      'canonical-scope',
      'workspace-authorization',
      'reference-resolution',
      'credential-authorization',
      'provider-execution',
      'sanitization',
    ])
  })

  it.each(['gmail.labels', 'github.installationRepositories'])(
    'keeps generic organization browsing admin-only for %s',
    async (selectorKey) => {
      mocks.requireOrganizationMembership.mockRejectedValueOnce(new Error('Admin required'))
      await expect(
        execute({ selectorKey, scope: { kind: 'organization', organizationId: 'org-1' } })
      ).rejects.toThrow('Admin required')
      expect(mocks.requireOrganizationMembership).toHaveBeenCalledWith(
        principal,
        'org-1',
        'admin',
        'knowledge.use'
      )
      expect(mocks.getAttachment).not.toHaveBeenCalled()
    }
  )

  it('refuses organization GitHub installation browsing from workspace scope before resolving credentials', async () => {
    mocks.resolveScope.mockResolvedValue({
      workspaceId: 'workspace-1',
      workspaceOrganizationId: null,
      allowPersonalApiKeys: true,
      selectorKey: 'github.installationRepositories',
      selectorManifest: getSelectorManifestEntry('github.installationRepositories'),
      selectorScope: scope,
    })
    await expect(execute({ selectorKey: 'github.installationRepositories' })).rejects.toThrow(
      'Context unavailable'
    )
    expect(mocks.authorizeCredential).not.toHaveBeenCalled()
    expect(mocks.executeAttachment).not.toHaveBeenCalled()
  })

  it.each([
    ['the person whose Chat turn listed options', true, 'user-1'],
    ['no one for a stand-in turn', false, null],
  ])('has the credential use name %s', async (_label, userIsActing, actorId) => {
    mocks.getAttachment.mockReturnValue({
      destination: 'fixed',
      credential: { kind: 'stored', field: 'oauthCredential', serviceIds: ['gmail'] },
      auditCredentialUse: true,
      execute: mocks.executeAttachment,
    })
    mocks.authorizeCredential.mockResolvedValue({
      suppliedId: 'credential-1',
      providerId: 'google-email',
      access: { workspaceCredentialId: 'credential-1', credentialType: 'oauth' },
    })
    mocks.executeAttachment.mockImplementation(async ({ recordCredentialUse }) => {
      recordCredentialUse('google-email')
      return { kind: 'list', items: [] }
    })

    await executeSelector.execute({
      principal: createDelegatedPrincipal({ audience: SELECTOR_DELEGATION_AUDIENCE, userIsActing }),
      input: {
        selectorKey: 'gmail.labels',
        scope,
        context: { oauthCredential: 'credential-1' },
        request: { kind: 'list' },
      },
    })

    expect(mocks.recordCredentialAccess).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ attribution: expect.objectContaining({ actorId }) })
    )
  })

  /**
   * The picker is a use of the integration, not a neutral list: it reaches the
   * provider's API with the caller's credential. The authorization funnel never
   * sees which integration a selector key stands for, so the allowlist decision
   * is asserted from the use case instead.
   */
  it('refuses a selector whose integration the permission group excludes', async () => {
    mockResolvePermissionGroupConfig.mockResolvedValue({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      allowedIntegrations: ['slack_v2'],
    })

    await expect(execute()).rejects.toBeInstanceOf(IntegrationNotAllowedError)

    expect(mocks.events).toEqual([
      'canonical-scope',
      'workspace-authorization',
      'reference-resolution',
      'credential-authorization',
    ])
  })

  /**
   * `serviceIds` names which credentials a selector accepts, not which resource
   * it reads. `google.drive` accepts a Drive, Docs, Sheets or Forms connection
   * because all four carry Drive scope, but it only ever calls the Drive API.
   * Judging the accepted set let a group that permits `google_sheets_v2` and
   * excludes `google_drive` read Drive through it.
   */
  it('refuses a multi-service selector whose own resource is excluded', async () => {
    mocks.authorizeCredential.mockImplementation(async () => {
      mocks.events.push('credential-authorization')
      return { suppliedId: 'credential-1', providerId: 'google-sheets' }
    })
    mocks.getAttachment.mockReturnValue({
      destination: 'fixed',
      credential: {
        kind: 'stored',
        field: 'oauthCredential',
        serviceIds: ['google-drive', 'google-docs', 'google-sheets', 'google-forms'],
        resourceServiceId: 'google-drive',
      },
      execute: mocks.executeAttachment,
    })
    mockResolvePermissionGroupConfig.mockResolvedValue({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      allowedIntegrations: ['google_sheets_v2'],
    })

    await expect(execute()).rejects.toBeInstanceOf(IntegrationNotAllowedError)
    expect(mocks.executeAttachment).not.toHaveBeenCalled()
  })

  /**
   * The hole this closes: a selector authenticated from raw context fields
   * (CloudWatch's AWS keys, IMAP's host and password) carries no credential
   * policy, so the gate used to resolve it to an empty service list and return
   * without checking — reaching the third party with the caller's keys under an
   * allowlist that never named it.
   */
  it('refuses a raw-context selector whose declared integration is excluded', async () => {
    mocks.getAttachment.mockReturnValue({
      destination: 'fixed',
      integrationBlockTypes: ['cloudwatch'],
      execute: mocks.executeAttachment,
    })
    mockResolvePermissionGroupConfig.mockResolvedValue({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      allowedIntegrations: ['slack_v2'],
    })

    await expect(execute()).rejects.toBeInstanceOf(IntegrationNotAllowedError)
    expect(mocks.executeAttachment).not.toHaveBeenCalled()
  })

  it('prepares non-fixed destinations after credential authorization and before provider execution', async () => {
    const prepare = vi.fn(async () => {
      mocks.events.push('destination-preparation')
      return { baseUrl: 'https://credential-bound.example.com' }
    })
    mocks.getAttachment.mockReturnValueOnce({
      destination: { kind: 'credential-bound', prepare },
      credential: { kind: 'stored', field: 'oauthCredential', serviceIds: ['gmail'] },
      execute: vi.fn(async (_args: ExecuteServerSelectorArgs, preparedDestination: unknown) => {
        mocks.events.push('provider-execution')
        expect(preparedDestination).toEqual({
          baseUrl: 'https://credential-bound.example.com',
        })
        return { kind: 'list', items: [{ id: 'label-1', label: 'Inbox' }] }
      }),
    })

    await expect(execute()).resolves.toMatchObject({ kind: 'list' })

    expect(mocks.events).toEqual([
      'canonical-scope',
      'workspace-authorization',
      'reference-resolution',
      'credential-authorization',
      'destination-preparation',
      'provider-execution',
      'sanitization',
    ])
  })

  it('binds the request signal to credentials and does not present a late provider result', async () => {
    const controller = new AbortController()
    let markProviderStarted!: () => void
    let finishProvider!: (result: { kind: 'list'; items: never[] }) => void
    const providerStarted = new Promise<void>((resolve) => {
      markProviderStarted = resolve
    })
    mocks.executeAttachment.mockImplementationOnce(
      (args: ExecuteServerSelectorArgs) =>
        new Promise((resolve) => {
          expect(args.credential?.signal).toBe(controller.signal)
          markProviderStarted()
          finishProvider = resolve
        })
    )

    const pending = execute({ signal: controller.signal })
    await providerStarted

    const abortReason = new DOMException('Selector request canceled', 'AbortError')
    controller.abort(abortReason)
    finishProvider({ kind: 'list', items: [] })

    await expect(pending).rejects.toBe(abortReason)
    expect(mocks.sanitize).not.toHaveBeenCalled()
    expect(mocks.logger.info).not.toHaveBeenCalledWith('Executed selector', expect.anything())
  })

  it('exposes safe truncation state without diagnostic details', async () => {
    const { sanitizeSelectorResult } = await vi.importActual<
      typeof import('@/lib/selectors/server/sanitize')
    >('@/lib/selectors/server/sanitize')
    mocks.executeAttachment.mockResolvedValueOnce({
      kind: 'list',
      items: [{ id: 'label-1', label: 'Inbox' }],
      diagnostics: { truncated: { reason: 'provider-cap', pages: 10, limit: 2_000 } },
    })
    mocks.sanitize.mockImplementationOnce(sanitizeSelectorResult)

    const result = await execute()

    expect(result).toEqual({
      kind: 'list',
      items: [{ id: 'label-1', label: 'Inbox' }],
      truncated: true,
    })
    expect(result).not.toHaveProperty('diagnostics')
    expect(JSON.stringify(result)).not.toContain('provider-cap')
    expect(mocks.logger.warn).toHaveBeenCalledWith(
      'Selector provider result reached a configured cap',
      expect.objectContaining({
        selectorKey: 'gmail.labels',
        reason: 'provider-cap',
        pages: 10,
        limit: 2_000,
      })
    )
  })

  it('rejects extra context and unsupported capabilities before secret resolution', async () => {
    await expect(
      execute({
        context: { oauthCredential: 'credential-1', domain: 'tenant.example.com' },
        request: { kind: 'list', search: 'private query' },
      })
    ).rejects.toEqual(new SelectorContextUnavailableError('search_not_supported'))

    expect(mocks.events).toEqual(['canonical-scope', 'workspace-authorization'])
    expect(mocks.resolveReferences).not.toHaveBeenCalled()
    expect(mocks.authorizeCredential).not.toHaveBeenCalled()
    expect(mocks.executeAttachment).not.toHaveBeenCalled()
  })

  it('names the required context field a request left out', async () => {
    const error = await execute({ context: {} }).catch((caught: unknown) => caught)

    expect(error).toMatchObject({
      reason: 'context_field_required',
      fields: ['oauthCredential'],
    })
  })

  it('names the context field a selector does not accept, never its value', async () => {
    const error = await execute({
      context: { oauthCredential: 'credential-1', domain: 'tenant.example.com' },
    }).catch((caught: unknown) => caught)

    expect(error).toMatchObject({ reason: 'context_field_not_allowed', fields: ['domain'] })
    expect((error as Error).message).not.toContain('tenant.example.com')
    expect(mocks.resolveReferences).not.toHaveBeenCalled()
  })

  it('rejects oversized resolved context before credentials, destinations, or providers', async () => {
    const prepare = vi.fn(async () => ({ baseUrl: 'https://example.com' }))
    mocks.getAttachment.mockReturnValueOnce({
      destination: { kind: 'credential-bound', prepare },
      credential: { kind: 'stored', field: 'oauthCredential', serviceIds: ['gmail'] },
      execute: mocks.executeAttachment,
    })
    mocks.resolveReferences.mockImplementationOnce(async () => {
      mocks.events.push('reference-resolution')
      return {
        context: { oauthCredential: 'x'.repeat(16_385) },
        request: { kind: 'list' },
        references: new Map(),
      }
    })

    await expect(execute()).rejects.toEqual(new SelectorContextUnavailableError())

    expect(mocks.authorizeCredential).not.toHaveBeenCalled()
    expect(prepare).not.toHaveBeenCalled()
    expect(mocks.executeAttachment).not.toHaveBeenCalled()
    expect(mocks.logger.warn).not.toHaveBeenCalled()
  })

  it.each([
    ['empty', ''],
    ['oversized', 'x'.repeat(16_385)],
  ])(
    'rejects %s resolved detail ids before credentials, destinations, or providers',
    async (_case, resolvedId) => {
      const prepare = vi.fn(async () => ({ baseUrl: 'https://example.com' }))
      mocks.resolveScope.mockImplementationOnce(async () => {
        mocks.events.push('canonical-scope')
        return {
          workspaceId: 'workspace-1',
          workspaceOrganizationId: null,
          allowPersonalApiKeys: true,
          selectorKey: 'google.drive',
          selectorManifest: getSelectorManifestEntry('google.drive'),
          selectorScope: scope,
        }
      })
      mocks.getAttachment.mockReturnValueOnce({
        destination: { kind: 'credential-bound', prepare },
        credential: { kind: 'stored', field: 'oauthCredential', serviceIds: ['google-drive'] },
        execute: mocks.executeAttachment,
      })
      mocks.resolveReferences.mockImplementationOnce(async () => {
        mocks.events.push('reference-resolution')
        return {
          context: { oauthCredential: 'credential-1' },
          request: { kind: 'detail', id: resolvedId },
          references: new Map(),
        }
      })

      await expect(
        execute({
          selectorKey: 'google.drive',
          request: { kind: 'detail', id: '{{GOOGLE_FILE_ID}}' },
        })
      ).rejects.toEqual(new SelectorContextUnavailableError())

      expect(mocks.authorizeCredential).not.toHaveBeenCalled()
      expect(prepare).not.toHaveBeenCalled()
      expect(mocks.executeAttachment).not.toHaveBeenCalled()
      expect(mocks.logger.warn).not.toHaveBeenCalled()
    }
  )

  it("keeps an egress outage as Sim's outage instead of folding it into options unavailable", async () => {
    mocks.executeAttachment.mockRejectedValueOnce(new OutboundRoutingError('GATEWAY_UNAVAILABLE'))

    await expect(execute()).rejects.toBeInstanceOf(OutboundRoutingError)
  })

  it('projects provider failures to a safe error and never logs request context', async () => {
    mocks.executeAttachment.mockRejectedValueOnce(
      new Error('upstream leaked selector-secret-canary for {{GMAIL_CREDENTIAL_ID}}')
    )

    await expect(execute()).rejects.toEqual(new SelectorOptionsUnavailableError())

    expect(mocks.logger.warn).toHaveBeenCalledOnce()
    const logged = JSON.stringify(mocks.logger.warn.mock.calls)
    expect(logged).not.toContain('selector-secret-canary')
    expect(logged).not.toContain('GMAIL_CREDENTIAL_ID')
    expect(logged).not.toContain('credential-1')
    expect(logged).not.toContain('context')
  })

  it.each([
    {
      name: 'restores exact detail-id repeats after sanitization',
      referenceName: 'GOOGLE_FILE_ID',
      resolvedId: 'resolved-file-id',
    },
    {
      name: 'restores a reference whose spelling overlaps its resolved ID',
      referenceName: 'ID',
      resolvedId: 'ID',
    },
  ])('$name', async ({ referenceName, resolvedId }) => {
    const { sanitizeSelectorResult } = await vi.importActual<
      typeof import('@/lib/selectors/server/sanitize')
    >('@/lib/selectors/server/sanitize')
    const originalId = `{{${referenceName}}}`

    mocks.resolveScope.mockImplementationOnce(async () => {
      mocks.events.push('canonical-scope')
      return {
        workspaceId: 'workspace-1',
        workspaceOrganizationId: null,
        allowPersonalApiKeys: true,
        selectorKey: 'google.drive',
        selectorManifest: getSelectorManifestEntry('google.drive'),
        selectorScope: scope,
      }
    })
    mocks.resolveReferences.mockImplementationOnce(async ({ protectedValues }) => {
      mocks.events.push('reference-resolution')
      protectedValues.add(resolvedId)
      return {
        context: { oauthCredential: 'credential-1' },
        request: { kind: 'detail', id: resolvedId },
        references: new Map([
          [
            'request.id',
            {
              field: 'request.id',
              name: referenceName,
              scope: 'workspace',
              visible: false,
            },
          ],
        ]),
      }
    })
    mocks.executeAttachment.mockImplementationOnce(async () => {
      mocks.events.push('provider-execution')
      return {
        kind: 'detail',
        item: {
          id: resolvedId,
          label: resolvedId,
          meta: { resourceId: resolvedId, mimeType: 'application/pdf' },
        },
      }
    })
    mocks.sanitize.mockImplementationOnce((result, protectedValues, options) => {
      mocks.events.push('sanitization')
      expect(result).toEqual({
        kind: 'detail',
        item: {
          id: resolvedId,
          label: resolvedId,
          meta: { resourceId: resolvedId, mimeType: 'application/pdf' },
        },
      })
      expect(protectedValues.contains(resolvedId)).toBe(true)
      expect(options).toEqual({ allowedDetailExactProtectedValue: resolvedId })
      return sanitizeSelectorResult(result, protectedValues, options)
    })

    await expect(
      execute({
        selectorKey: 'google.drive',
        request: { kind: 'detail', id: originalId },
      })
    ).resolves.toEqual({
      kind: 'detail',
      item: {
        id: originalId,
        label: originalId,
        meta: { resourceId: originalId, mimeType: 'application/pdf' },
      },
    })
  })

  describe('batched detail lookups', () => {
    beforeEach(() => {
      mocks.resolveScope.mockResolvedValue({
        workspaceId: 'workspace-1',
        workspaceOrganizationId: null,
        allowPersonalApiKeys: true,
        selectorKey: 'google.drive',
        selectorManifest: getSelectorManifestEntry('google.drive'),
        selectorScope: scope,
      })
      mocks.resolveReferences.mockImplementation(async ({ request }) => ({
        context: { oauthCredential: 'credential-1' },
        request,
        references: new Map(),
      }))
      mocks.executeAttachment.mockImplementation(async ({ request }: ExecuteServerSelectorArgs) => {
        if (request.kind !== 'detail') throw new Error('Expected a single detail lookup')
        return { kind: 'detail', item: { id: request.id, label: `Label ${request.id}` } }
      })
    })

    function executeDetails(ids: string[], selectorKey = 'google.drive') {
      return execute({ selectorKey, request: { kind: 'details', ids } })
    }

    it('authorizes each id the same way a single detail request does', async () => {
      await expect(executeDetails(['file-a', 'file-b', 'file-a'])).resolves.toEqual({
        kind: 'details',
        results: [
          { id: 'file-a', item: { id: 'file-a', label: 'Label file-a' } },
          { id: 'file-b', item: { id: 'file-b', label: 'Label file-b' } },
        ],
      })

      expect(mocks.resolveReferences.mock.calls.map(([input]) => input.request)).toEqual([
        { kind: 'detail', id: 'file-a' },
        { kind: 'detail', id: 'file-b' },
      ])
      expect(mocks.authorizeCredential).toHaveBeenCalledTimes(2)
      expect(mocks.sanitize).toHaveBeenCalledTimes(2)
    })

    it('reports one failed id alone and keeps the others', async () => {
      mocks.executeAttachment.mockImplementation(async ({ request }: ExecuteServerSelectorArgs) => {
        if (request.kind !== 'detail' || request.id === 'file-b') throw new Error('upstream down')
        return {
          kind: 'detail',
          item: request.id === 'file-c' ? null : { id: request.id, label: 'A' },
        }
      })

      await expect(executeDetails(['file-a', 'file-b', 'file-c'])).resolves.toEqual({
        kind: 'details',
        results: [
          { id: 'file-a', item: { id: 'file-a', label: 'A' } },
          { id: 'file-b', failed: true },
          { id: 'file-c', item: null },
        ],
      })
    })

    it('marks an id the provider rate-limited as a 429 and keeps other failures opaque', async () => {
      mocks.executeAttachment.mockImplementation(async ({ request }: ExecuteServerSelectorArgs) => {
        if (request.kind === 'detail' && request.id === 'file-a') {
          throw new SelectorOptionsUnavailableError(429)
        }
        if (request.kind === 'detail' && request.id === 'file-b') throw new Error('upstream down')
        return { kind: 'detail', item: { id: 'file-c', label: 'C' } }
      })

      await expect(executeDetails(['file-a', 'file-b', 'file-c'])).resolves.toEqual({
        kind: 'details',
        results: [
          { id: 'file-a', failed: true, status: 429 },
          { id: 'file-b', failed: true },
          { id: 'file-c', item: { id: 'file-c', label: 'C' } },
        ],
      })
    })

    it('throws a refusal every id shares with its own error', async () => {
      mocks.authorizeCredential.mockRejectedValue(new SelectorConnectionUnavailableError())

      await expect(executeDetails(['file-a', 'file-b'])).rejects.toEqual(
        new SelectorConnectionUnavailableError()
      )
      expect(mocks.executeAttachment).not.toHaveBeenCalled()
    })

    it('runs at most five provider lookups at once', async () => {
      let inFlight = 0
      let peak = 0
      let release = () => {}
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      mocks.executeAttachment.mockImplementation(async ({ request }: ExecuteServerSelectorArgs) => {
        inFlight += 1
        peak = Math.max(peak, inFlight)
        await gate
        inFlight -= 1
        return {
          kind: 'detail',
          item: { id: request.kind === 'detail' ? request.id : '', label: 'A' },
        }
      })

      const pending = executeDetails(Array.from({ length: 12 }, (_, index) => `file-${index}`))
      await vi.waitFor(() => expect(inFlight).toBe(5))
      release()
      await pending

      expect(peak).toBe(5)
    })

    it('starts no further lookups once the request is aborted', async () => {
      const controller = new AbortController()
      mocks.executeAttachment.mockImplementation(async ({ request }: ExecuteServerSelectorArgs) => {
        controller.abort()
        return {
          kind: 'detail',
          item: { id: request.kind === 'detail' ? request.id : '', label: 'A' },
        }
      })

      await expect(
        execute({
          selectorKey: 'google.drive',
          request: {
            kind: 'details',
            ids: Array.from({ length: 12 }, (_, index) => `file-${index}`),
          },
          signal: controller.signal,
        })
      ).rejects.toMatchObject({ name: 'AbortError' })
      expect(mocks.resolveReferences.mock.calls.length).toBeLessThanOrEqual(5)
    })

    it('refuses a batch for a selector without detail lookups before resolving references', async () => {
      mocks.resolveScope.mockResolvedValue({
        workspaceId: 'workspace-1',
        workspaceOrganizationId: null,
        allowPersonalApiKeys: true,
        selectorKey: 'gmail.labels',
        selectorManifest: getSelectorManifestEntry('gmail.labels'),
        selectorScope: scope,
      })

      await expect(executeDetails(['label-a', 'label-b'], 'gmail.labels')).rejects.toEqual(
        new SelectorContextUnavailableError('detail_not_supported')
      )
      expect(mocks.resolveReferences).not.toHaveBeenCalled()
    })
  })
})
