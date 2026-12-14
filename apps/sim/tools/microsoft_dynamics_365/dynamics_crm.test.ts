import { describe, expect, it } from 'vitest'
import { microsoftDynamics365CloseCaseTool } from '@/tools/microsoft_dynamics_365/close_case'
import { microsoftDynamics365CloseOpportunityTool } from '@/tools/microsoft_dynamics_365/close_opportunity'
import { microsoftDynamics365CreateRecordTool } from '@/tools/microsoft_dynamics_365/create_record'
import { microsoftDynamics365GetRecordTool } from '@/tools/microsoft_dynamics_365/get_record'
import { microsoftDynamics365ListRecordsTool } from '@/tools/microsoft_dynamics_365/list_records'
import { microsoftDynamics365QualifyLeadTool } from '@/tools/microsoft_dynamics_365/qualify_lead'
import { microsoftDynamics365SearchRecordsTool } from '@/tools/microsoft_dynamics_365/search_records'
import type {
  DataverseCloseCaseParams,
  DataverseCloseOpportunityParams,
  DataverseCreateRecordParams,
  DataverseGetRecordParams,
  DataverseListRecordsParams,
  DataverseQualifyLeadParams,
  DataverseSearchParams,
} from '@/tools/microsoft_dynamics_365/types'
import { microsoftDynamics365UpdateRecordTool } from '@/tools/microsoft_dynamics_365/update_record'
import { getDynamics365BaseUrl, normalizeDataverseGuid } from '@/tools/microsoft_dynamics_365/utils'

const ENVIRONMENT_ALIAS = 'https://contoso.crm.dynamics.com'
const ENVIRONMENT_URL = 'https://contoso.api.crm.dynamics.com'
const ACCESS_TOKEN = 'test-access-token'
const LEAD_ID = '11111111-1111-4111-8111-111111111111'
const OPPORTUNITY_ID = '22222222-2222-4222-8222-222222222222'
const CASE_ID = '33333333-3333-4333-8333-333333333333'
const CURRENCY_ID = '44444444-4444-4444-8444-444444444444'
const CUSTOMER_ID = '55555555-5555-4555-8555-555555555555'
const CAMPAIGN_ID = '66666666-6666-4666-8666-666666666666'
const PROCESS_INSTANCE_ID = '77777777-7777-4777-8777-777777777777'

const LIST_PARAMS: DataverseListRecordsParams = {
  accessToken: ACCESS_TOKEN,
  instanceUrl: ENVIRONMENT_URL,
  environmentUrl: ENVIRONMENT_ALIAS,
  entitySetName: 'accounts',
}

const SEARCH_PARAMS: DataverseSearchParams = {
  accessToken: ACCESS_TOKEN,
  instanceUrl: ENVIRONMENT_URL,
  environmentUrl: ENVIRONMENT_ALIAS,
  searchTerm: 'Contoso',
}

const QUALIFY_PARAMS: DataverseQualifyLeadParams = {
  accessToken: ACCESS_TOKEN,
  instanceUrl: ENVIRONMENT_URL,
  environmentUrl: ENVIRONMENT_ALIAS,
  leadId: LEAD_ID,
  createAccount: true,
  createContact: true,
  createOpportunity: false,
}

const CLOSE_OPPORTUNITY_PARAMS: DataverseCloseOpportunityParams = {
  accessToken: ACCESS_TOKEN,
  instanceUrl: ENVIRONMENT_URL,
  environmentUrl: ENVIRONMENT_ALIAS,
  opportunityId: OPPORTUNITY_ID,
  outcome: 'won',
  subject: 'Opportunity won',
}

const CLOSE_CASE_PARAMS: DataverseCloseCaseParams = {
  accessToken: ACCESS_TOKEN,
  instanceUrl: ENVIRONMENT_URL,
  environmentUrl: ENVIRONMENT_ALIAS,
  caseId: CASE_ID,
  subject: 'Case resolved',
}

function resolveUrl<P>(url: string | ((params: P) => string), params: P): string {
  return typeof url === 'function' ? url(params) : url
}

type SearchRecordsParams = Parameters<
  NonNullable<typeof microsoftDynamics365SearchRecordsTool.request.body>
>[0]

function searchRecordsBody(params: SearchRecordsParams) {
  const { body } = microsoftDynamics365SearchRecordsTool.request
  if (!body) throw new Error('search records tool has no request body')
  return body(params)
}

describe('Microsoft Dataverse Dynamics CRM shared safety', () => {
  it.each([
    microsoftDynamics365ListRecordsTool,
    microsoftDynamics365GetRecordTool,
    microsoftDynamics365CreateRecordTool,
    microsoftDynamics365UpdateRecordTool,
    microsoftDynamics365SearchRecordsTool,
    microsoftDynamics365QualifyLeadTool,
    microsoftDynamics365CloseOpportunityTool,
    microsoftDynamics365CloseCaseTool,
  ])('$id strips OAuth authorization before following redirects', (tool) => {
    expect(tool.request.stripAuthOnRedirect).toBe(true)
  })

  it.each([
    microsoftDynamics365ListRecordsTool,
    microsoftDynamics365GetRecordTool,
    microsoftDynamics365CreateRecordTool,
    microsoftDynamics365UpdateRecordTool,
    microsoftDynamics365SearchRecordsTool,
    microsoftDynamics365QualifyLeadTool,
    microsoftDynamics365CloseOpportunityTool,
    microsoftDynamics365CloseCaseTool,
  ])('$id accepts instanceUrl only from credential resolution', (tool) => {
    expect(tool.oauth).toEqual({
      required: true,
      provider: 'microsoft-dataverse',
      authoritativeParams: ['instanceUrl'],
    })
  })

  it.each([
    ['https://contoso.crm.dynamics.com/', 'https://contoso.api.crm.dynamics.com'],
    ['https://contoso.crm4.dynamics.com', 'https://contoso.api.crm4.dynamics.com'],
    ['https://contoso.api.crm4.dynamics.com', 'https://contoso.api.crm4.dynamics.com'],
    ['https://contoso.crm9.dynamics.com', 'https://contoso.api.crm9.dynamics.com'],
  ])('accepts a public-cloud Dataverse environment host', (input, expected) => {
    expect(getDynamics365BaseUrl(input, expected)).toBe(expected)
  })

  it.each([
    'http://contoso.crm.dynamics.com',
    'https://user:password@contoso.crm.dynamics.com',
    'https://contoso.crm.dynamics.com:8443',
    'https://contoso.crm.dynamics.com/?tenant=other',
    'https://contoso.crm.dynamics.com/#fragment',
    'https://contoso.crm.dynamics.com/main.aspx',
    'https://contoso.crm.dynamics.com.attacker.example',
    'https://crm.dynamics.com',
    'https://contoso.crm.microsoftdynamics.de',
    'https://contoso.api.crm.microsoftdynamics.us',
    'https://contoso.crm.appsplatform.us',
    'https://contoso.api.crm.dynamics.cn',
  ])('rejects an untrusted Dataverse environment URL', (environmentUrl) => {
    expect(() => getDynamics365BaseUrl(environmentUrl, ENVIRONMENT_URL)).toThrow(
      /Dataverse environment URL/
    )
  })

  it('requires an environment-bound credential and rejects a different environment', () => {
    expect(() => getDynamics365BaseUrl(ENVIRONMENT_URL, '')).toThrow(
      'not bound to a trusted environment'
    )
    expect(() => getDynamics365BaseUrl(ENVIRONMENT_URL, 'https://other.crm.dynamics.com')).toThrow(
      'belongs to a different environment'
    )
  })

  it('rejects unsupported or path-injecting entity sets before building a request', () => {
    expect(() =>
      resolveUrl(microsoftDynamics365ListRecordsTool.request.url, {
        ...LIST_PARAMS,
        entitySetName: 'accounts/00000000-0000-0000-0000-000000000000',
      })
    ).toThrow('supported Dynamics 365 CRM entity set')
    expect(() =>
      resolveUrl(microsoftDynamics365GetRecordTool.request.url, {
        accessToken: ACCESS_TOKEN,
        instanceUrl: ENVIRONMENT_URL,
        environmentUrl: ENVIRONMENT_URL,
        entitySetName: 'custom_entities',
        recordId: LEAD_ID,
      })
    ).toThrow('supported Dynamics 365 CRM record entity set')
  })

  it('normalizes brace-wrapped GUIDs without accepting path injection', () => {
    expect(normalizeDataverseGuid(` {${LEAD_ID}} `, 'leadId')).toBe(LEAD_ID)
    expect(() => normalizeDataverseGuid(`${LEAD_ID})/contacts`, 'leadId')).toThrow(
      'leadId must be a valid GUID'
    )
    expect(() => normalizeDataverseGuid(`{${LEAD_ID}`, 'leadId')).toThrow(
      'leadId must be a valid GUID'
    )
  })
})

describe('microsoft_dynamics_365_list_records response validation', () => {
  it('uses a bounded page preference without $top for CRM continuation metadata', () => {
    const params = { ...LIST_PARAMS, pageSize: 25 }
    const nextLink = `${ENVIRONMENT_URL}/api/data/v9.2/accounts?$skiptoken=opaque`

    expect(resolveUrl(microsoftDynamics365ListRecordsTool.request.url, params)).toBe(
      `${ENVIRONMENT_URL}/api/data/v9.2/accounts`
    )
    expect(microsoftDynamics365ListRecordsTool.request.headers(params).Prefer).toContain(
      'odata.maxpagesize=25'
    )
    expect(microsoftDynamics365ListRecordsTool.request.headers(LIST_PARAMS).Prefer).toContain(
      'odata.maxpagesize=100'
    )
    expect(
      microsoftDynamics365ListRecordsTool.request.headers({
        ...LIST_PARAMS,
        nextLink,
        nextPageSize: 25,
      }).Prefer
    ).toContain('odata.maxpagesize=25')
    expect(
      microsoftDynamics365ListRecordsTool.request.headers({
        ...LIST_PARAMS,
        nextLink,
        nextPageSize: 25,
        pageSize: 25,
      }).Prefer
    ).toContain('odata.maxpagesize=25')
    expect(() =>
      microsoftDynamics365ListRecordsTool.request.headers({ ...LIST_PARAMS, nextLink })
    ).toThrow('nextPageSize is required when nextLink is provided')
    expect(() =>
      microsoftDynamics365ListRecordsTool.request.headers({
        ...LIST_PARAMS,
        nextLink,
        nextPageSize: 25,
        pageSize: 100,
      })
    ).toThrow('pageSize must match nextPageSize')
    expect(() =>
      microsoftDynamics365ListRecordsTool.request.headers({
        ...LIST_PARAMS,
        nextLink,
        nextPageSize: 0,
      })
    ).toThrow('nextPageSize must be an integer from 1 to 100')
    expect(() =>
      microsoftDynamics365ListRecordsTool.request.headers({ ...LIST_PARAMS, nextPageSize: 25 })
    ).toThrow('nextPageSize may only be provided with nextLink')
    expect(() =>
      microsoftDynamics365ListRecordsTool.request.headers({ ...LIST_PARAMS, pageSize: 101 })
    ).toThrow('pageSize must be an integer from 1 to 100')
    expect(() =>
      resolveUrl(microsoftDynamics365ListRecordsTool.request.url, {
        ...LIST_PARAMS,
        count: 'true&$top=5000',
      })
    ).toThrow('count must be true or false')
  })

  it('uses only a validated same-table continuation URL for the next page', () => {
    const nextLink = `${ENVIRONMENT_URL}/api/data/v9.2/accounts?$skiptoken=opaque`
    const aliasNextLink = `${ENVIRONMENT_ALIAS}/api/data/v9.2/accounts?$skiptoken=opaque`
    expect(
      resolveUrl(microsoftDynamics365ListRecordsTool.request.url, {
        ...LIST_PARAMS,
        nextLink,
        nextPageSize: 25,
        select: 'name',
        filter: 'statecode eq 0',
      })
    ).toBe(nextLink)
    expect(
      resolveUrl(microsoftDynamics365ListRecordsTool.request.url, {
        ...LIST_PARAMS,
        nextLink: aliasNextLink,
        nextPageSize: 25,
      })
    ).toBe(aliasNextLink)

    for (const invalidNextLink of [
      'https://attacker.example/api/data/v9.2/accounts?$skiptoken=opaque',
      `${ENVIRONMENT_URL}/api/data/v9.2/contacts?$skiptoken=opaque`,
      `${ENVIRONMENT_URL}/other/path?$skiptoken=opaque`,
      `${ENVIRONMENT_URL}/api/data/v9.2/accounts#fragment`,
      `https://user@contoso.crm.dynamics.com/api/data/v9.2/accounts?$skiptoken=opaque`,
      `${ENVIRONMENT_URL}/api/data/v9.2/accounts?x=${'a'.repeat(32_768)}`,
    ]) {
      expect(() =>
        resolveUrl(microsoftDynamics365ListRecordsTool.request.url, {
          ...LIST_PARAMS,
          nextLink: invalidNextLink,
          nextPageSize: 25,
        })
      ).toThrow(/nextLink/i)
    }
  })

  it('accepts an open-world OData page and preserves paging metadata', async () => {
    const response = Response.json({
      '@odata.context': `${ENVIRONMENT_URL}/api/data/v9.2/$metadata#accounts`,
      '@odata.count': 1,
      '@Microsoft.Dynamics.CRM.totalrecordcountlimitexceeded': false,
      '@odata.nextLink': `${ENVIRONMENT_URL}/api/data/v9.2/accounts?$skiptoken=opaque`,
      value: [{ accountid: 'account-1', name: 'Contoso', custom_field: 7 }],
      unrelatedFutureField: true,
    })

    await expect(
      microsoftDynamics365ListRecordsTool.transformResponse!(response, {
        ...LIST_PARAMS,
        pageSize: 25,
      })
    ).resolves.toEqual({
      success: true,
      output: {
        records: [{ accountid: 'account-1', name: 'Contoso', custom_field: 7 }],
        count: 1,
        totalCount: 1,
        totalCountLimitExceeded: false,
        nextLink: `${ENVIRONMENT_URL}/api/data/v9.2/accounts?$skiptoken=opaque`,
        nextPageSize: 25,
        success: true,
      },
    })
  })

  it.each([
    {},
    { value: null },
    { value: {} },
    { value: [null] },
    { value: [], '@odata.count': '1' },
    { value: [], '@Microsoft.Dynamics.CRM.totalrecordcountlimitexceeded': 'true' },
    { value: [], '@odata.nextLink': 7 },
    { value: [], '@odata.nextLink': 'https://attacker.example/api/data/v9.2/accounts' },
    { value: [], '@odata.nextLink': `${ENVIRONMENT_URL}/api/data/v9.2/contacts?$skiptoken=x` },
    { value: [], '@odata.nextLink': `${ENVIRONMENT_URL}/other/path?$skiptoken=opaque` },
  ])('rejects a malformed successful OData page', async (payload) => {
    await expect(
      microsoftDynamics365ListRecordsTool.transformResponse!(Response.json(payload), LIST_PARAMS)
    ).rejects.toThrow(/invalid Dataverse list records response/i)
  })
})

describe('microsoft_dynamics_365_update_record errors', () => {
  it('normalizes the record GUID and rejects path injection in direct invocation', async () => {
    const params = {
      accessToken: ACCESS_TOKEN,
      instanceUrl: ENVIRONMENT_URL,
      environmentUrl: ENVIRONMENT_URL,
      entitySetName: 'accounts',
      recordId: ` {${LEAD_ID}} `,
      data: { name: 'Updated' },
    }

    expect(resolveUrl(microsoftDynamics365UpdateRecordTool.request.url, params)).toBe(
      `${ENVIRONMENT_URL}/api/data/v9.2/accounts(${LEAD_ID})`
    )
    expect(() =>
      resolveUrl(microsoftDynamics365UpdateRecordTool.request.url, {
        ...params,
        recordId: `${LEAD_ID})/contacts(${CUSTOMER_ID}`,
      })
    ).toThrow('recordId must be a valid GUID')

    await expect(
      microsoftDynamics365UpdateRecordTool.transformResponse!(
        new Response(null, { status: 204 }),
        params
      )
    ).resolves.toEqual({
      success: true,
      output: { recordId: LEAD_ID, success: true },
    })
    await expect(
      microsoftDynamics365UpdateRecordTool.transformResponse!(new Response(null, { status: 204 }))
    ).rejects.toThrow('Missing Dataverse update record response context')
  })
})

describe('microsoft_dynamics_365 CRM record identity', () => {
  const createParams: DataverseCreateRecordParams = {
    accessToken: ACCESS_TOKEN,
    instanceUrl: ENVIRONMENT_URL,
    environmentUrl: ENVIRONMENT_URL,
    entitySetName: 'accounts',
    data: { name: 'Contoso' },
  }
  const getParams: DataverseGetRecordParams = {
    accessToken: ACCESS_TOKEN,
    instanceUrl: ENVIRONMENT_URL,
    environmentUrl: ENVIRONMENT_URL,
    entitySetName: 'accounts',
    recordId: LEAD_ID,
  }

  it('uses the mapped primary key for create instead of the first id-like response field', async () => {
    const record = {
      address1_addressid: CURRENCY_ID,
      accountid: LEAD_ID,
      name: 'Contoso',
    }

    await expect(
      microsoftDynamics365CreateRecordTool.transformResponse!(
        Response.json(record, { status: 201 }),
        createParams
      )
    ).resolves.toEqual({
      success: true,
      output: { recordId: LEAD_ID, record, success: true },
    })
  })

  it('rejects malformed or primary-key-less create representations', async () => {
    await expect(
      microsoftDynamics365CreateRecordTool.transformResponse!(
        new Response('not-json', { status: 201 }),
        createParams
      )
    ).rejects.toThrow(/expected a JSON object/)
    await expect(
      microsoftDynamics365CreateRecordTool.transformResponse!(
        Response.json({ address1_addressid: CURRENCY_ID }, { status: 201 }),
        createParams
      )
    ).rejects.toThrow(/accountid must be a GUID string/)
  })

  it('returns the validated requested ID for get regardless of response key order', async () => {
    const record = {
      address1_addressid: CURRENCY_ID,
      accountid: LEAD_ID,
      name: 'Contoso',
    }

    await expect(
      microsoftDynamics365GetRecordTool.transformResponse!(Response.json(record), getParams)
    ).resolves.toEqual({
      success: true,
      output: { recordId: LEAD_ID, record, success: true },
    })
  })
})

describe('microsoft_dynamics_365_search response validation', () => {
  it('accepts the PascalCase SearchEntity keys from the Dataverse query example', () => {
    const entities = JSON.stringify([
      { Name: 'account', SelectColumns: ['name'], Filter: 'statecode eq 0' },
    ])
    expect(searchRecordsBody({ ...SEARCH_PARAMS, entities })).toMatchObject({ entities })
    expect(() =>
      searchRecordsBody({
        ...SEARCH_PARAMS,
        entities: JSON.stringify([{ Name: 'systemuser' }]),
      })
    ).toThrow('entities contains an unsupported Dynamics 365 CRM table')
  })

  it('parses the documented escaped response and tolerates unrelated fields', async () => {
    const innerResponse = {
      Error: null,
      Value: [
        {
          Id: 'record-1',
          EntityName: 'account',
          ObjectTypeCode: 1,
          Attributes: { name: 'Contoso' },
          Highlights: { name: ['{crmhit}Contoso{/crmhit}'] },
          Score: 1.5,
          futureResultField: 'preserved',
        },
      ],
      Facets: { entityname: [{ count: 1, value: 'account' }] },
      Count: 1,
      futureResponseField: true,
    }

    const response = Response.json({
      '@odata.context': `${ENVIRONMENT_URL}/api/data/v9.2/$metadata#Microsoft.Dynamics.CRM.searchqueryResponse`,
      response: JSON.stringify(innerResponse),
      unrelatedOuterField: true,
    })

    await expect(
      microsoftDynamics365SearchRecordsTool.transformResponse!(response, SEARCH_PARAMS)
    ).resolves.toEqual({
      success: true,
      output: {
        results: innerResponse.Value,
        totalCount: 1,
        count: 1,
        facets: innerResponse.Facets,
        success: true,
      },
    })
  })

  it.each([
    {},
    { response: {} },
    { response: '{not-json' },
    { response: JSON.stringify({ Count: 0 }) },
    { response: JSON.stringify({ Value: [], Count: '0' }) },
    { response: JSON.stringify({ Value: [null], Count: 1 }) },
    { response: JSON.stringify({ Value: [{}], Count: 1 }) },
    {
      response: JSON.stringify({
        Value: [
          {
            Id: 'record-1',
            EntityName: 'account',
            ObjectTypeCode: 1,
            Attributes: {},
            Score: Number.NaN,
          },
        ],
        Count: 1,
      }),
    },
    {
      response: JSON.stringify({
        Value: [
          {
            Id: 'record-1',
            EntityName: 'account',
            ObjectTypeCode: 1.5,
            Attributes: {},
            Score: 1,
          },
        ],
        Count: 1,
      }),
    },
    {
      response: JSON.stringify({
        Value: [
          {
            Id: 'record-1',
            EntityName: 'account',
            ObjectTypeCode: 1,
            Attributes: {},
            Highlights: { name: 'not-an-array' },
            Score: 1,
          },
        ],
        Count: 1,
      }),
    },
    {
      response: JSON.stringify({
        Value: [
          {
            Id: 'record-1',
            EntityName: 'account',
            ObjectTypeCode: 1,
            Attributes: {},
            Score: 1,
          },
        ],
        Facets: { entityname: 'not-an-array' },
        Count: 1,
      }),
    },
  ])('rejects a malformed successful search response', async (payload) => {
    await expect(
      microsoftDynamics365SearchRecordsTool.transformResponse!(
        Response.json(payload),
        SEARCH_PARAMS
      )
    ).rejects.toThrow(/invalid Dataverse search response/i)
  })

  it('surfaces a documented provider error delivered inside HTTP 200', async () => {
    const response = Response.json({
      response: JSON.stringify({
        Error: {
          code: 'SearchServiceError',
          message: 'Dataverse Search is unavailable for this environment',
          propertybag: { correlationId: 'correlation-1' },
        },
        Value: [],
        Count: 0,
      }),
    })

    await expect(
      microsoftDynamics365SearchRecordsTool.transformResponse!(response, SEARCH_PARAMS)
    ).rejects.toThrow('Dataverse Search is unavailable for this environment')
  })
})

describe('microsoft_dynamics_365_qualify_lead', () => {
  it('preserves explicit false booleans and a zero status reason', () => {
    expect(
      microsoftDynamics365QualifyLeadTool.request.body!({
        ...QUALIFY_PARAMS,
        createAccount: false,
        createContact: false,
        statusReason: 0,
      })
    ).toEqual({
      CreateAccount: false,
      CreateContact: false,
      CreateOpportunity: false,
      Status: 0,
    })
  })

  it('serializes documented opportunity entity references only when requested', () => {
    expect(
      microsoftDynamics365QualifyLeadTool.request.body!({
        ...QUALIFY_PARAMS,
        createOpportunity: true,
        opportunityCurrencyId: CURRENCY_ID,
        opportunityCustomerId: CUSTOMER_ID,
        opportunityCustomerType: 'account',
        sourceCampaignId: CAMPAIGN_ID,
        processInstanceId: PROCESS_INSTANCE_ID,
        processInstanceEntityType: 'leadtoopportunitysalesprocess',
      })
    ).toEqual({
      CreateAccount: true,
      CreateContact: true,
      CreateOpportunity: true,
      Status: 3,
      OpportunityCurrencyId: {
        '@odata.type': 'Microsoft.Dynamics.CRM.transactioncurrency',
        transactioncurrencyid: CURRENCY_ID,
      },
      OpportunityCustomerId: {
        '@odata.type': 'Microsoft.Dynamics.CRM.account',
        accountid: CUSTOMER_ID,
      },
      SourceCampaignId: {
        '@odata.type': 'Microsoft.Dynamics.CRM.campaign',
        campaignid: CAMPAIGN_ID,
      },
      ProcessInstanceId: {
        '@odata.type': 'Microsoft.Dynamics.CRM.leadtoopportunitysalesprocess',
        businessprocessflowinstanceid: PROCESS_INSTANCE_ID,
      },
    })
  })

  it('rejects a non-boolean direct invocation and an unsafe lead ID', () => {
    expect(() =>
      microsoftDynamics365QualifyLeadTool.request.body!({
        ...QUALIFY_PARAMS,
        createAccount: 0 as unknown as boolean,
      })
    ).toThrow('createAccount must be a boolean')
    expect(() =>
      resolveUrl(microsoftDynamics365QualifyLeadTool.request.url, {
        ...QUALIFY_PARAMS,
        leadId: `${LEAD_ID})/contacts`,
      })
    ).toThrow('leadId must be a valid GUID')
  })
})

describe('microsoft_dynamics_365_close_opportunity', () => {
  it('does not enable automatic retries for lifecycle mutations', () => {
    expect(microsoftDynamics365QualifyLeadTool.request.retry).toBeUndefined()
    expect(microsoftDynamics365CloseOpportunityTool.request.retry).toBeUndefined()
    expect(microsoftDynamics365CloseCaseTool.request.retry).toBeUndefined()
  })

  it.each([
    ['won' as const, 'WinOpportunity', 3],
    ['lost' as const, 'LoseOpportunity', 4],
  ])('builds the exact %s action request', (outcome, action, status) => {
    const params = { ...CLOSE_OPPORTUNITY_PARAMS, outcome }
    expect(resolveUrl(microsoftDynamics365CloseOpportunityTool.request.url, params)).toBe(
      `${ENVIRONMENT_URL}/api/data/v9.2/${action}`
    )
    expect(microsoftDynamics365CloseOpportunityTool.request.body!(params)).toEqual({
      OpportunityClose: {
        'opportunityid@odata.bind': `/opportunities(${OPPORTUNITY_ID})`,
        subject: 'Opportunity won',
      },
      Status: status,
    })
  })

  it('preserves optional text and a zero custom status reason', () => {
    expect(
      microsoftDynamics365CloseOpportunityTool.request.body!({
        ...CLOSE_OPPORTUNITY_PARAMS,
        description: '',
        statusReason: 0,
      })
    ).toEqual({
      OpportunityClose: {
        'opportunityid@odata.bind': `/opportunities(${OPPORTUNITY_ID})`,
        subject: 'Opportunity won',
        description: '',
      },
      Status: 0,
    })
  })

  it('rejects invalid outcomes, GUIDs, and subjects', () => {
    expect(() =>
      resolveUrl(microsoftDynamics365CloseOpportunityTool.request.url, {
        ...CLOSE_OPPORTUNITY_PARAMS,
        outcome: 'open' as unknown as 'won',
      })
    ).toThrow('outcome must be won or lost')
    expect(() =>
      microsoftDynamics365CloseOpportunityTool.request.body!({
        ...CLOSE_OPPORTUNITY_PARAMS,
        opportunityId: 'not-a-guid',
      })
    ).toThrow('opportunityId must be a valid GUID')
    expect(() =>
      microsoftDynamics365CloseOpportunityTool.request.body!({
        ...CLOSE_OPPORTUNITY_PARAMS,
        subject: 'x'.repeat(201),
      })
    ).toThrow(/at most 200 characters/)
  })
})

describe('microsoft_dynamics_365_close_case', () => {
  it('builds the exact CloseIncident body and preserves zero values', () => {
    expect(resolveUrl(microsoftDynamics365CloseCaseTool.request.url, CLOSE_CASE_PARAMS)).toBe(
      `${ENVIRONMENT_URL}/api/data/v9.2/CloseIncident`
    )
    expect(
      microsoftDynamics365CloseCaseTool.request.body!({
        ...CLOSE_CASE_PARAMS,
        description: 'Resolved with customer',
        timeSpent: 0,
        statusReason: 0,
      })
    ).toEqual({
      IncidentResolution: {
        'incidentid@odata.bind': `/incidents(${CASE_ID})`,
        subject: 'Case resolved',
        description: 'Resolved with customer',
        timespent: 0,
      },
      Status: 0,
    })
  })

  it('rejects invalid case IDs and resolution subjects', () => {
    expect(() =>
      microsoftDynamics365CloseCaseTool.request.body!({
        ...CLOSE_CASE_PARAMS,
        caseId: 'not-a-guid',
      })
    ).toThrow('caseId must be a valid GUID')
    expect(() =>
      microsoftDynamics365CloseCaseTool.request.body!({
        ...CLOSE_CASE_PARAMS,
        subject: 'x'.repeat(201),
      })
    ).toThrow(/at most 200 characters/)
  })
})
