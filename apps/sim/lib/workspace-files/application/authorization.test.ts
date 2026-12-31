import type { Principal } from '@sim/auth/principal'
import {
  createPersonalApiKeyPrincipal,
  createSessionPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)

import { PersonalApiKeysDisabledError } from '@/lib/core/application'
import type { OrchestrationError } from '@/lib/core/orchestration/types'
import { authorizeWorkspaceFileAccess } from '@/lib/workspace-files/application/authorization'
import { fileOperations } from '@/lib/workspace-files/application/operations'

const resolvePermission = workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission

const authorizationContext = {
  workspaceId: 'workspace-1',
  workspaceOrganizationId: 'organization-1',
  allowPersonalApiKeys: true,
  fileId: 'file-1',
}

async function expectForbidden(principal: Principal) {
  await expect(
    authorizeWorkspaceFileAccess(principal, fileOperations.rename, authorizationContext)
  ).rejects.toMatchObject<Partial<OrchestrationError>>({ code: 'forbidden' })
}

describe('file operation authorization', () => {
  beforeEach(() => {
    resolvePermission.mockResolvedValue('write')
  })

  it('rejects a reader for a write operation', async () => {
    resolvePermission.mockResolvedValue('read')
    await expectForbidden(createSessionPrincipal())
  })

  it('lets a workspace key use its fixed write ceiling only in its own workspace', async () => {
    await authorizeWorkspaceFileAccess(
      createWorkspaceApiKeyPrincipal(),
      fileOperations.rename,
      authorizationContext
    )
    expect(resolvePermission).not.toHaveBeenCalled()

    await expectForbidden({
      kind: 'workspace_api_key',
      workspaceId: 'workspace-2',
      keyId: 'key-2',
      access: 'write',
    })
  })

  it("refuses a member's personal key when the workspace disables them", async () => {
    resolvePermission.mockResolvedValue('admin')
    await expect(
      authorizeWorkspaceFileAccess(createPersonalApiKeyPrincipal(), fileOperations.rename, {
        ...authorizationContext,
        allowPersonalApiKeys: false,
      })
    ).rejects.toBeInstanceOf(PersonalApiKeysDisabledError)
  })

  it('rejects a disallowed principal kind before principal-specific authorization', async () => {
    await expect(
      authorizeWorkspaceFileAccess(createPersonalApiKeyPrincipal(), fileOperations.compiledCheck, {
        ...authorizationContext,
        allowPersonalApiKeys: false,
      })
    ).rejects.toMatchObject<Partial<OrchestrationError>>({
      code: 'forbidden',
      message: 'Principal kind personal_api_key cannot perform operation files.compiled_check',
    })
    expect(resolvePermission).not.toHaveBeenCalled()
  })

  it('reauthorizes a valid file-scoped Copilot delegation as its human subject', async () => {
    await authorizeWorkspaceFileAccess(
      {
        kind: 'delegated',
        serviceId: 'copilot',
        userIsActing: true,
        subjectUserId: 'user-1',
        workspaceId: 'workspace-1',
        delegationId: 'delegation-1',
        audience: 'sim:workspace-files',
        issuedAt: new Date(Date.now() - 1_000),
        expiresAt: new Date(Date.now() + 60_000),
        resourceScope: { fileId: 'file-1', chatId: 'chat-1' },
      },
      fileOperations.rename,
      authorizationContext
    )

    expect(resolvePermission).toHaveBeenCalledWith(
      'user-1',
      'workspace-1',
      'organization-1',
      undefined,
      { forUpdate: undefined }
    )
  })

  it('admits executor delegation only for explicitly declared file-tool operations', async () => {
    const principal = {
      kind: 'delegated' as const,
      serviceId: 'executor' as const,
      subjectUserId: 'user-1',
      workspaceId: 'workspace-1',
      delegationId: 'delegation-1',
      audience: 'sim:workspace-files',
      issuedAt: new Date(Date.now() - 1_000),
      expiresAt: new Date(Date.now() + 60_000),
      resourceScope: { fileId: 'file-1', executionId: 'execution-1' },
    }

    await authorizeWorkspaceFileAccess(
      principal,
      fileOperations.updateContent,
      authorizationContext
    )
    expect(resolvePermission).toHaveBeenCalledTimes(1)

    resolvePermission.mockClear()
    await expect(
      authorizeWorkspaceFileAccess(principal, fileOperations.rename, authorizationContext)
    ).rejects.toMatchObject<Partial<OrchestrationError>>({
      code: 'forbidden',
      message: 'Delegated service executor cannot perform operation files.rename',
    })
    expect(resolvePermission).not.toHaveBeenCalled()
  })

  it('rejects expired or wrong-file delegations before permission lookup', async () => {
    const base = {
      kind: 'delegated' as const,
      serviceId: 'copilot' as const,
      userIsActing: true,
      subjectUserId: 'user-1',
      workspaceId: 'workspace-1',
      delegationId: 'delegation-1',
      audience: 'sim:workspace-files',
      issuedAt: new Date(Date.now() - 10_000),
    }

    await expectForbidden({
      ...base,
      expiresAt: new Date(Date.now() - 1),
      resourceScope: { fileId: 'file-1' },
    })
    await expectForbidden({
      ...base,
      expiresAt: new Date(Date.now() + 60_000),
      resourceScope: { fileId: 'file-2' },
    })
    expect(resolvePermission).not.toHaveBeenCalled()
  })
})
