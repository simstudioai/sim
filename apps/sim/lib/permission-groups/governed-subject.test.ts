import { describe, expect, it } from 'vitest'
import { markCopilotWorkspaceInvocation } from '@/lib/core/application/copilot-workspace-invocation'
import { createCopilotChatPrincipal } from '@/lib/mothership/auth/application-delegation'
import { runSecretAuthority } from '@/lib/mothership/auth/run-authority'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'

function chatInvocation(userIsActing: boolean) {
  const principal = createCopilotChatPrincipal(
    { userId: 'user-1', workspaceId: 'workspace-1', chatId: 'chat-1' },
    'sim:test'
  )
  markCopilotWorkspaceInvocation(principal, runSecretAuthority({ userId: 'user-1', userIsActing }))
  return principal
}

describe('principalHoldsGrants', () => {
  it('never counts grants for a Chat invocation whose turn runs for a stand-in', () => {
    expect(principalHoldsGrants(chatInvocation(true), 'user-1')).toBe(true)
    expect(principalHoldsGrants(chatInvocation(false), 'user-1')).toBe(false)
  })
})
