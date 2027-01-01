import { member, organization } from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { flushMacrotask } from '@sim/testing/helpers/async'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { queueTableRows, resetDbChainMock } from '@sim/testing/mocks/database.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/audit', () => auditMock)

import { readOrganizationName } from '@/lib/mothership/chat/organization-name'

describe('readOrganizationName', () => {
  beforeEach(() => resetDbChainMock())

  it("adds no refused access to the organization's audit log for a guest", async () => {
    queueTableRows(member, [])
    queueTableRows(organization, [{ id: 'org' }])
    const name = await readOrganizationName(createSessionPrincipal({ userId: 'guest' }), 'org')
    await flushMacrotask()
    expect(name).toBeUndefined()
    expect(auditMockFns.mockRecordAccessDenied).not.toHaveBeenCalled()
  })
})
