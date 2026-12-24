import type { ToolResponse } from '@/tools/types'

/** Every Famulor tool authenticates with the saved Famulor API key credential. */
interface FamulorAuthParams {
  accessToken: string
  /** Famulor API base URL of the credential; blank uses https://app.famulor.io/api/v1. */
  domain?: string | null
}

interface FamulorPageParams extends FamulorAuthParams {
  limit?: number | string
  offset?: number | string
}

export interface FamulorListAssistantsParams extends FamulorPageParams {}

export interface FamulorGetAssistantParams extends FamulorAuthParams {
  assistantId: string
}

export interface FamulorListCallsParams extends FamulorPageParams {
  assistantId?: string
  campaignId?: string
  status?: string
  direction?: string
  sort?: string
  from?: string
  to?: string
  sentiment?: string
  success?: boolean | string
  q?: string
}

export interface FamulorGetCallParams extends FamulorAuthParams {
  callId: string
}

export interface FamulorCreateCallParams extends FamulorAuthParams {
  assistantId: string
  toNumber: string
  phoneNumberId?: string
  lead?: unknown
  variables?: unknown
  waitForCapacity?: boolean | string
}

export interface FamulorListCampaignsParams extends FamulorPageParams {
  status?: string
}

export interface FamulorGetCampaignParams extends FamulorAuthParams {
  campaignId: string
}

export interface FamulorListLeadsParams extends FamulorPageParams {
  search?: string
  campaignId?: string
  dnc?: boolean | string
}

export interface FamulorListCampaignLeadsParams extends FamulorPageParams {
  campaignId: string
  status?: string
  displayStatus?: string
}

export interface FamulorCreateLeadParams extends FamulorAuthParams {
  phone?: string
  email?: string
  name?: string
  tags?: unknown
  customFields?: unknown
}

export interface FamulorAddCampaignLeadsParams extends FamulorAuthParams {
  campaignId: string
  phone?: string
  email?: string
  name?: string
  customFields?: unknown
  leads?: unknown
}

export interface FamulorDeleteLeadParams extends FamulorAuthParams {
  campaignId: string
  leadId: string
}

export interface FamulorListPhoneNumbersParams extends FamulorPageParams {
  assistantId?: string
  status?: string
  country?: string
}

interface FamulorAssistant {
  id: string | null
  name: string | null
  tags: string[]
  isActive: boolean | null
  mode: string | null
  systemPrompt: string | null
  firstMessage: string | null
  primaryLanguage: string | null
  timezone: string | null
  outboundPhoneNumberId: string | null
  knowledgebaseId: string | null
  recordingEnabled: boolean | null
  maxCallDurationSec: number | null
  complianceStatus: string | null
  variables: unknown[]
  createdAt: string | null
  updatedAt: string | null
}

interface FamulorPagination {
  limit: number | null
  offset: number | null
  total: number | null
}

interface FamulorCall {
  id: string | null
  assistantId: string | null
  phoneNumberId: string | null
  direction: string | null
  fromNumber: string | null
  toNumber: string | null
  status: string | null
  failure: Record<string, unknown> | null
  startedAt: string | null
  answeredAt: string | null
  endedAt: string | null
  durationSec: number | null
  summary: string | null
  sentiment: string | null
  success: boolean | null
  analysis: Record<string, unknown> | null
  amdResult: string | null
  leadId: string | null
  qaScore: number | null
  qaPassed: boolean | null
  metadata: Record<string, unknown>
  createdAt: string | null
  updatedAt: string | null
}

interface FamulorCampaign {
  id: string | null
  name: string | null
  status: string | null
  channel: string | null
  assistantId: string | null
  scheduledStartAt: string | null
  concurrency: number | null
  retryMax: number | null
  retryDelayMinutes: number | null
  callingWindows: Record<string, unknown>
  timezone: string | null
  startedAt: string | null
  completedAt: string | null
  totalLeads: number | null
  createdAt: string | null
  updatedAt: string | null
}

interface FamulorLead {
  id: string | null
  campaignId: string | null
  phone: string | null
  name: string | null
  email: string | null
  tags: string[]
  customFields: Record<string, unknown>
  status: string | null
  displayStatus: string | null
  attempts: number | null
  nextAttemptAt: string | null
  lastCallId: string | null
  createdAt: string | null
  updatedAt: string | null
}

interface FamulorPhoneNumber {
  id: string | null
  number: string | null
  label: string | null
  assistantId: string | null
  status: string | null
  source: string | null
  countryIso: string | null
  numberType: string | null
  directionInbound: boolean | null
  directionOutbound: boolean | null
  smsCapable: boolean | null
  createdAt: string | null
  updatedAt: string | null
}

export interface FamulorListAssistantsResponse extends ToolResponse {
  output: { assistants: FamulorAssistant[]; pagination: FamulorPagination }
}

export interface FamulorGetAssistantResponse extends ToolResponse {
  output: { assistant: FamulorAssistant }
}

export interface FamulorListCallsResponse extends ToolResponse {
  output: { calls: FamulorCall[]; pagination: FamulorPagination }
}

export interface FamulorGetCallResponse extends ToolResponse {
  output: {
    call: FamulorCall & {
      structuredTranscript: string | null
      transcript: unknown
      recordingUrl: string | null
      events: unknown[]
      contact: Record<string, unknown> | null
    }
  }
}

export interface FamulorCreateCallResponse extends ToolResponse {
  output: {
    call: FamulorCall | null
    queued: boolean
    scheduledCallbackId: string | null
  }
}

export interface FamulorListCampaignsResponse extends ToolResponse {
  output: { campaigns: FamulorCampaign[]; pagination: FamulorPagination }
}

export interface FamulorGetCampaignResponse extends ToolResponse {
  output: { campaign: FamulorCampaign }
}

export interface FamulorListLeadsResponse extends ToolResponse {
  output: { leads: FamulorLead[]; pagination: FamulorPagination }
}

export interface FamulorCreateLeadResponse extends ToolResponse {
  output: { id: string | null; created: boolean | null }
}

export interface FamulorAddCampaignLeadsResponse extends ToolResponse {
  output: {
    lead: FamulorLead | null
    leads: FamulorLead[]
    created: number | null
    dncFlagged: number | null
    invalid: number | null
  }
}

export interface FamulorDeleteLeadResponse extends ToolResponse {
  output: {
    id: string | null
    campaignId: string | null
    removedFromCampaign: boolean | null
    deleted: boolean | null
  }
}

export interface FamulorListPhoneNumbersResponse extends ToolResponse {
  output: { phoneNumbers: FamulorPhoneNumber[]; pagination: FamulorPagination }
}
