import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import type { BrevoAccountResponse, BrevoAuthParams } from '@/tools/brevo/types'
import { BREVO_AUTH_PARAMS, BREVO_OAUTH, BREVO_READ, brevoUrl } from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/get-account */
export const brevoGetAccountTool: ToolConfig<BrevoAuthParams, BrevoAccountResponse> = {
  id: 'brevo_get_account',
  name: 'Brevo Get Account',
  description:
    'Get the Brevo account: owner, company, plans and remaining credits, and the SMTP relay settings.',
  version: '1.0.0',
  effect: 'read',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: { ...BREVO_AUTH_PARAMS },
  request: { ...BREVO_READ, url: () => brevoUrl('/account') },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        organizationId: toStringOrNull(data.organization_id),
        userId: toNumberOrNull(data.user_id),
        email: toStringOrNull(data.email),
        firstName: toStringOrNull(data.firstName),
        lastName: toStringOrNull(data.lastName),
        companyName: toStringOrNull(data.companyName),
        enterprise: toBooleanOrNull(data.enterprise),
        address: toRecordOrNull(data.address),
        plan: toArray(data.plan).map((entry) => toRecord(entry)),
        planVerticals: toArray(data.planVerticals).map((entry) => toRecord(entry)),
        relay: toRecordOrNull(data.relay),
        marketingAutomation: toRecordOrNull(data.marketingAutomation),
      },
    }
  },
  outputs: {
    organizationId: { type: 'string', description: 'Organization ID', nullable: true },
    userId: { type: 'number', description: 'User ID', nullable: true },
    email: { type: 'string', description: 'Login email address', nullable: true },
    firstName: { type: 'string', description: 'First name', nullable: true },
    lastName: { type: 'string', description: 'Last name', nullable: true },
    companyName: { type: 'string', description: 'Company name', nullable: true },
    enterprise: {
      type: 'boolean',
      description: 'Whether the account has enterprise features',
      nullable: true,
    },
    address: {
      type: 'json',
      description: 'Company address',
      nullable: true,
      properties: {
        street: { type: 'string', description: 'Street' },
        city: { type: 'string', description: 'City' },
        zipCode: { type: 'string', description: 'Zip code' },
        country: { type: 'string', description: 'Country' },
      },
    },
    plan: {
      type: 'array',
      description: 'Plans and their remaining credits',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', description: 'payAsYouGo, free, subscription or sms' },
          credits: { type: 'number', description: 'Remaining credits' },
          creditsType: { type: 'string', description: 'Credit type, such as sendLimit' },
          startDate: { type: 'string', description: 'Plan start date', optional: true },
          endDate: { type: 'string', description: 'Plan end date', optional: true },
        },
      },
    },
    planVerticals: {
      type: 'array',
      description: 'Plans per product area (Marketing, Chat, CRM)',
      items: {
        type: 'object',
        properties: {
          planCategory: { type: 'string', description: 'Marketing, Chat or CRM' },
          planType: { type: 'string', description: 'Plan type' },
          name: { type: 'string', description: 'Plan name' },
          status: { type: 'string', description: 'active or inactive' },
          startDate: {
            type: 'string',
            description: 'Plan start date (Unix timestamp)',
            optional: true,
          },
          endDate: {
            type: 'string',
            description: 'Plan end date (Unix timestamp)',
            optional: true,
          },
          users: {
            type: 'json',
            description: 'User seats (purchasedSeats, usedSeats)',
            optional: true,
          },
          credits: { type: 'string', description: 'Credits of the plan', optional: true },
        },
      },
    },
    relay: {
      type: 'json',
      description: 'Transactional email (SMTP relay) settings',
      nullable: true,
      properties: {
        enabled: { type: 'boolean', description: 'Whether transactional email is enabled' },
        data: {
          type: 'json',
          description: 'SMTP relay host, port and login (relay, port, userName)',
        },
      },
    },
    marketingAutomation: {
      type: 'json',
      description: 'Marketing Automation status and tracker key',
      nullable: true,
      properties: {
        enabled: { type: 'boolean', description: 'Whether Marketing Automation is on' },
        key: { type: 'string', description: 'Tracker ID', optional: true },
      },
    },
  },
}
