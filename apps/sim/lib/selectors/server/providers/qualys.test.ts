import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import {
  selectorCredentialBundleMock,
  selectorCredentialBundleMockFns,
} from '@sim/testing/mocks/selector-credential-bundle.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/selectors/server/providers/credential-bundle', () => selectorCredentialBundleMock)

import { SelectorContextUnavailableError } from '@/lib/selectors/server/errors'
import { createSelectorProtectedValues } from '@/lib/selectors/server/protected-values'
import { qualysSelectorAttachments } from '@/lib/selectors/server/providers/qualys'
import type { ExecuteServerSelectorArgs } from '@/lib/selectors/server/types'

const resolveCredential = selectorCredentialBundleMockFns.mockResolveSelectorCredentialBundle
const mockFetch = vi.fn<typeof fetch>()

function args(request: ExecuteServerSelectorArgs['request']): ExecuteServerSelectorArgs {
  return {
    selectorKey: 'qualys.jobs',
    context: { oauthCredential: 'credential-1' },
    request,
    scope: { kind: 'workspace', workspaceId: 'workspace-1' },
    workspaceId: 'workspace-1',
    principal: createSessionPrincipal(),
    requesterUserId: 'user-1',
    credential: { suppliedId: 'credential-1' },
    references: new Map(),
    protectedValues: createSelectorProtectedValues(),
  }
}

describe('Qualys job selector', () => {
  beforeEach(() => {
    mockFetch.mockReset()
    vi.stubGlobal('fetch', mockFetch)
    resolveCredential.mockResolvedValue({ accessToken: 'qualys-jwt', domain: 'us2' })
  })

  it.each(['../users', 'job id', 'a/b'])(
    'refuses the saved job id %j as bad context before calling Qualys',
    async (id) => {
      await expect(
        qualysSelectorAttachments['qualys.jobs'].execute(args({ kind: 'detail', id }))
      ).rejects.toBeInstanceOf(SelectorContextUnavailableError)
      expect(mockFetch).not.toHaveBeenCalled()
    }
  )
})
