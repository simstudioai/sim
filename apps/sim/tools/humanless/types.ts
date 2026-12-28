import type { ToolResponse } from '@/tools/types'

export interface InboxParams {
  accessToken: string
}

export interface GetInboxParams extends InboxParams {
  identityId: string
}

export interface CreateInboxResponse extends ToolResponse {
  output: { identityId: string; email: string; expiresAt: string }
}

export interface GetInboxResponse extends ToolResponse {
  output: {
    status: string
    expiresAt: string | null
    hasEmail: boolean
    hasSms: boolean
    hasTotp: boolean
    paused: boolean
    requiresApproval: boolean | null
  }
}
