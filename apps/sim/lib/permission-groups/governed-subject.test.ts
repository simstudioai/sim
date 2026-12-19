import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { markCopilotWorkspaceInvocation } from '@/lib/core/application/copilot-workspace-invocation'
import { createCopilotChatPrincipal } from '@/lib/mothership/auth/application-delegation'
import { runSecretAuthority } from '@/lib/mothership/auth/run-authority'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'

const chatPrincipal = () =>
  createCopilotChatPrincipal(
    { userId: 'user-1', workspaceId: 'workspace-1', chatId: 'chat-1' },
    'sim:test'
  )

function invocation(userIsActing: boolean) {
  const principal = chatPrincipal()
  markCopilotWorkspaceInvocation(principal, runSecretAuthority({ userId: 'user-1', userIsActing }))
  return principal
}

describe('principalHoldsGrants', () => {
  it("counts a person's own principal", () => {
    expect(principalHoldsGrants(createSessionPrincipal(), 'user-1')).toBe(true)
  })

  it('counts a Copilot principal only when it was minted for an acting turn', () => {
    expect(principalHoldsGrants(invocation(true), 'user-1')).toBe(true)
    expect(principalHoldsGrants(invocation(false), 'user-1')).toBe(false)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('holds no grants for an unmarked, serialized, or expired Copilot principal', () => {
    const acting = invocation(true)
    expect(principalHoldsGrants(chatPrincipal(), 'user-1')).toBe(false)
    expect(principalHoldsGrants(structuredClone(acting), 'user-1')).toBe(false)

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(acting.expiresAt.getTime() + 1)
    expect(principalHoldsGrants(acting, 'user-1')).toBe(false)
  })
})
