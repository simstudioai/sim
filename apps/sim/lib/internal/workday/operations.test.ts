import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const clientMocks = vi.hoisted(() => ({
  Change_JobAsync: vi.fn(),
  Change_Personal_InformationAsync: vi.fn(),
  Get_OrganizationsAsync: vi.fn(),
  Get_WorkersAsync: vi.fn(),
  Hire_EmployeeAsync: vi.fn(),
  Put_ApplicantAsync: vi.fn(),
  Put_Onboarding_Plan_AssignmentAsync: vi.fn(),
  Terminate_EmployeeAsync: vi.fn(),
  createWorkdaySoapClient: vi.fn(),
}))

vi.mock('@/lib/internal/workday/client', () => ({
  createWorkdaySoapClient: clientMocks.createWorkdaySoapClient,
  extractRefId: (reference: { ID?: { $value?: string; _?: string } } | undefined) =>
    reference?.ID?.$value ?? reference?.ID?._ ?? null,
  normalizeSoapArray: <T>(value: T | T[] | undefined) =>
    value === undefined ? [] : Array.isArray(value) ? value : [value],
  parseSoapBoolean: (value: unknown) => {
    if (typeof value === 'boolean') return value
    if (value === 'true' || value === '1') return true
    if (value === 'false' || value === '0') return false
    return null
  },
  parseSoapNumber: (value: unknown) => {
    if (value === null || value === undefined || value === '') return null
    const number = Number(value)
    return Number.isFinite(number) ? number : null
  },
  wdRef: (idType: string, idValue: string) => ({
    ID: { attributes: { 'wd:type': idType }, $value: idValue },
  }),
}))

import {
  executeWorkdayCreatePrehire,
  executeWorkdayGetCompensation,
  executeWorkdayGetOrganizations,
  executeWorkdayGetWorker,
  executeWorkdayListWorkers,
  executeWorkdayTerminate,
} from '@/lib/internal/workday/operations'

const CREDENTIALS = {
  tenantUrl: 'https://wd2-impl-services1.workday.com',
  tenant: 'example',
  username: 'user',
  password: 'not-a-real-password',
}

const CLIENT = {
  Change_JobAsync: clientMocks.Change_JobAsync,
  Change_Personal_InformationAsync: clientMocks.Change_Personal_InformationAsync,
  Get_OrganizationsAsync: clientMocks.Get_OrganizationsAsync,
  Get_WorkersAsync: clientMocks.Get_WorkersAsync,
  Hire_EmployeeAsync: clientMocks.Hire_EmployeeAsync,
  Put_ApplicantAsync: clientMocks.Put_ApplicantAsync,
  Put_Onboarding_Plan_AssignmentAsync: clientMocks.Put_Onboarding_Plan_AssignmentAsync,
  Terminate_EmployeeAsync: clientMocks.Terminate_EmployeeAsync,
}

describe('Workday operations', () => {
  const NOW = '2026-12-01T12:00:00.000Z'

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(NOW))
    clientMocks.createWorkdaySoapClient.mockResolvedValue(CLIENT)
    for (const operation of Object.values(CLIENT)) operation.mockResolvedValue([{}])
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('maps singleton workers and preserves pagination semantics', async () => {
    clientMocks.Get_WorkersAsync.mockResolvedValue([
      {
        Response_Data: {
          Worker: {
            Worker_Reference: { ID: { $value: 'worker-1' } },
            Worker_Descriptor: 'Ada Lovelace',
            Worker_Data: {
              Personal_Data: { name: 'Ada' },
              Employment_Data: { status: 'active' },
            },
          },
        },
        Response_Results: { Total_Results: '42' },
      },
    ])

    const result = await executeWorkdayListWorkers({ ...CREDENTIALS, limit: 10, offset: 20 })

    expect(clientMocks.Get_WorkersAsync).toHaveBeenCalledWith({
      Response_Filter: { Page: 3, Count: 10 },
      Response_Group: {
        Include_Reference: true,
        Include_Personal_Information: true,
        Include_Employment_Information: true,
      },
    })
    expect(result).toEqual({
      success: true,
      output: {
        workers: [
          {
            id: 'worker-1',
            descriptor: 'Ada Lovelace',
            personalData: { name: 'Ada' },
            employmentData: { status: 'active' },
          },
        ],
        total: 42,
      },
    })
  })

  function workdayPages(totalRows: number) {
    return async ({ Response_Filter }: { Response_Filter: { Page: number; Count: number } }) => {
      const first = (Response_Filter.Page - 1) * Response_Filter.Count
      const ids = Array.from(
        { length: Math.max(0, Math.min(Response_Filter.Count, totalRows - first)) },
        (_, index) => `worker-${first + index}`
      )
      return [
        {
          Response_Data: {
            Worker: ids.map((id) => ({ Worker_Reference: { ID: { $value: id } } })),
          },
          Response_Results: { Total_Results: String(totalRows) },
        },
      ]
    }
  }

  it.each([
    { offset: 30, last: 49, calls: 2 },
    { offset: 90, last: 99, calls: 1 },
    { offset: 40, last: 59, calls: 1 },
  ])(
    'returns rows $offset-$last of 100 for limit 20 and offset $offset',
    async ({ offset, last, calls }) => {
      clientMocks.Get_WorkersAsync.mockImplementation(workdayPages(100))
      const result = await executeWorkdayListWorkers({ ...CREDENTIALS, limit: 20, offset })
      expect(result.output.workers.map((worker) => worker.id)).toEqual(
        Array.from({ length: last - offset + 1 }, (_, index) => `worker-${offset + index}`)
      )
      expect(result.output.total).toBe(100)
      expect(clientMocks.Get_WorkersAsync).toHaveBeenCalledTimes(calls)
    }
  )

  function responseFilters(...mocks: (typeof clientMocks.Get_WorkersAsync)[]) {
    return mocks.flatMap((mock) =>
      mock.mock.calls.map(
        ([request]) => (request as { Response_Filter: Record<string, unknown> }).Response_Filter
      )
    )
  }

  it('reads both pages of a mid-page offset at one entry moment a minute back, in WSDL order', async () => {
    clientMocks.Get_WorkersAsync.mockImplementation(workdayPages(100))
    clientMocks.Get_OrganizationsAsync.mockImplementation(async (request) => {
      const [workers] = await workdayPages(100)(request)
      return [
        {
          Response_Data: {
            Organization: workers.Response_Data.Worker.map((worker) => ({
              Organization_Reference: worker.Worker_Reference,
            })),
          },
          Response_Results: workers.Response_Results,
        },
      ]
    })

    await executeWorkdayListWorkers({ ...CREDENTIALS, limit: 20, offset: 30 })
    vi.setSystemTime(new Date('2026-12-01T12:05:00.000Z'))
    await executeWorkdayGetOrganizations({ ...CREDENTIALS, limit: 20, offset: 30 })

    expect(
      responseFilters(clientMocks.Get_WorkersAsync, clientMocks.Get_OrganizationsAsync)
    ).toEqual([
      { As_Of_Entry_DateTime: '2026-12-01T11:59:00.000Z', Page: 2, Count: 20 },
      { As_Of_Entry_DateTime: '2026-12-01T11:59:00.000Z', Page: 3, Count: 20 },
      { As_Of_Entry_DateTime: '2026-12-01T12:04:00.000Z', Page: 2, Count: 20 },
      { As_Of_Entry_DateTime: '2026-12-01T12:04:00.000Z', Page: 3, Count: 20 },
    ])
    for (const filter of responseFilters(clientMocks.Get_WorkersAsync)) {
      expect(Object.keys(filter)).toEqual(['As_Of_Entry_DateTime', 'Page', 'Count'])
    }
  })

  it('sends no entry moment when a page-aligned offset reads one page', async () => {
    clientMocks.Get_WorkersAsync.mockImplementation(workdayPages(100))
    clientMocks.Get_OrganizationsAsync.mockResolvedValue([{}])

    await executeWorkdayListWorkers({ ...CREDENTIALS, limit: 20, offset: 40 })
    await executeWorkdayListWorkers({
      ...CREDENTIALS,
      changedSince: '2026-11-01',
      changedThrough: '2026-11-02T06:00:00Z',
    })
    await executeWorkdayGetOrganizations({ ...CREDENTIALS, limit: 20, offset: 40 })

    expect(
      responseFilters(clientMocks.Get_WorkersAsync, clientMocks.Get_OrganizationsAsync)
    ).toEqual([
      { Page: 3, Count: 20 },
      { Page: 1, Count: 20 },
      { Page: 3, Count: 20 },
    ])
  })

  it('reads both pages of a past changed-since window as of a minute ago, not its end', async () => {
    clientMocks.Get_WorkersAsync.mockImplementation(workdayPages(100))

    await executeWorkdayListWorkers({
      ...CREDENTIALS,
      limit: 20,
      offset: 5,
      changedSince: '2026-11-01',
      changedThrough: '2026-11-02T06:00:00Z',
    })

    expect(responseFilters(clientMocks.Get_WorkersAsync)).toEqual([
      { As_Of_Entry_DateTime: '2026-12-01T11:59:00.000Z', Page: 1, Count: 20 },
      { As_Of_Entry_DateTime: '2026-12-01T11:59:00.000Z', Page: 2, Count: 20 },
    ])
  })

  it.each(['2026-02-30', '2026-04-31T00:00:00', '2026-02-29T10:00:00+05:00'])(
    'rejects the impossible calendar date %s instead of rolling it into the next month',
    async (changedSince) => {
      await expect(executeWorkdayListWorkers({ ...CREDENTIALS, changedSince })).rejects.toThrow(
        /ISO 8601/
      )
      expect(clientMocks.Get_WorkersAsync).not.toHaveBeenCalled()
    }
  )

  function firstCallArgs(mock: typeof clientMocks.Get_WorkersAsync): Record<string, unknown> {
    const call = mock.mock.calls[0]
    if (!call) throw new Error('Expected the SOAP operation to be called')
    return call[0] as Record<string, unknown>
  }

  it('reads compensation plans from the Worker_Compensation_DataType element names', async () => {
    clientMocks.Get_WorkersAsync.mockResolvedValue([
      {
        Response_Data: {
          Worker: {
            Worker_Data: {
              Compensation_Data: {
                Salary_and_Hourly_Data: {
                  Compensation_Plan_Reference: {
                    ID: { $value: 'base' },
                    attributes: { Descriptor: 'Base Pay' },
                  },
                  Amount: '120000',
                },
                Commission_Plan_Data: {
                  Compensation_Plan_Reference: { ID: { $value: 'commission' } },
                  Target_Amount: '15000',
                },
              },
            },
          },
        },
      },
    ])

    const result = await executeWorkdayGetCompensation({ ...CREDENTIALS, workerId: '04345' })

    expect(result.output.compensationPlans).toEqual([
      expect.objectContaining({ id: 'base', planName: 'Base Pay', amount: 120000 }),
      expect.objectContaining({ id: 'commission', amount: 15000 }),
    ])
  })

  it('reads the organization descriptor attribute and clamps the page size', async () => {
    clientMocks.Get_OrganizationsAsync.mockResolvedValue([
      {
        Response_Data: {
          Organization: {
            Organization_Reference: {
              ID: { $value: 'org-1' },
              attributes: { Descriptor: 'Engineering' },
            },
          },
        },
      },
    ])

    const result = await executeWorkdayGetOrganizations({ ...CREDENTIALS, limit: 5000 })

    expect(result.output.organizations[0]?.descriptor).toBe('Engineering')
    expect(firstCallArgs(clientMocks.Get_OrganizationsAsync).Response_Filter).toEqual({
      Page: 1,
      Count: 999,
    })
  })

  it('sends pre-hire contact data in schema order with a qualified Public attribute', async () => {
    await executeWorkdayCreatePrehire({
      ...CREDENTIALS,
      legalName: 'Ada Lovelace',
      email: 'ada@example.com',
      phoneNumber: '555-0100',
      address: '1 Main St',
    })

    const args = firstCallArgs(clientMocks.Put_ApplicantAsync) as {
      Applicant_Data: { Personal_Data: { Contact_Data: Record<string, unknown[]> } }
    }
    const contactData = args.Applicant_Data.Personal_Data.Contact_Data
    expect(Object.keys(contactData)).toEqual(['Address_Data', 'Phone_Data', 'Email_Address_Data'])
    expect(contactData.Address_Data?.[0]).toMatchObject({
      Address_Line_Data: { attributes: { 'wd:Type': 'ADDRESS_LINE_1' }, $value: '1 Main St' },
      Usage_Data: { attributes: { 'wd:Public': 'true' } },
    })
  })

  it('sends Last_Day_of_Work before the termination reason', async () => {
    await executeWorkdayTerminate({
      ...CREDENTIALS,
      workerId: '04345',
      terminationDate: '2026-12-01',
      reason: 'Resignation',
    })

    const args = firstCallArgs(clientMocks.Terminate_EmployeeAsync) as {
      Terminate_Employee_Data: { Terminate_Event_Data: Record<string, unknown> }
    }
    expect(Object.keys(args.Terminate_Employee_Data.Terminate_Event_Data)).toEqual([
      'Last_Day_of_Work',
      'Primary_Reason_Reference',
      'Notification_Date',
    ])
  })

  it('sends list filters as Request_Criteria ahead of Response_Filter, in WSDL order', async () => {
    const result = await executeWorkdayListWorkers({
      ...CREDENTIALS,
      activeOnly: true,
      workerType: 'contingent',
      changedSince: '2026-11-01T08:00:00',
      changedThrough: '2026-11-02',
    })

    const args = firstCallArgs(clientMocks.Get_WorkersAsync)
    expect(Object.keys(args)).toEqual(['Request_Criteria', 'Response_Filter', 'Response_Group'])
    const criteria = args.Request_Criteria as Record<string, unknown>
    expect(Object.keys(criteria)).toEqual([
      'Transaction_Log_Criteria_Data',
      'Exclude_Inactive_Workers',
      'Exclude_Employees',
    ])
    expect(criteria.Transaction_Log_Criteria_Data).toEqual({
      Transaction_Date_Range_Data: {
        Updated_From: '2026-11-01T08:00:00.000Z',
        Updated_Through: '2026-11-02T00:00:00.000Z',
      },
    })
    expect(result.output.changedThrough).toBe('2026-11-02T00:00:00.000Z')
  })

  it('sends effective-date and business process type criteria after the entry window, in WSDL order', async () => {
    const result = await executeWorkdayListWorkers({
      ...CREDENTIALS,
      changedSince: '2026-11-01T08:00:00Z',
      effectiveSince: '2026-11-15',
      effectiveThrough: '2026-12-31',
      transactionTypes: 'Termination, ,Hire',
    })

    const criteria = firstCallArgs(clientMocks.Get_WorkersAsync).Request_Criteria as Record<
      string,
      Record<string, unknown>
    >
    const transactionLog = criteria.Transaction_Log_Criteria_Data
    expect(Object.keys(transactionLog)).toEqual([
      'Transaction_Date_Range_Data',
      'Transaction_Type_References',
    ])
    expect(Object.entries(transactionLog.Transaction_Date_Range_Data as object)).toEqual([
      ['Updated_From', '2026-11-01T08:00:00.000Z'],
      ['Updated_Through', '2026-12-01T11:59:00.000Z'],
      ['Effective_From', '2026-11-15T00:00:00.000Z'],
      ['Effective_Through', '2026-12-31T00:00:00.000Z'],
    ])
    expect(transactionLog.Transaction_Type_References).toEqual({
      Transaction_Type_Reference: [
        { ID: { attributes: { 'wd:type': 'Business_Process_Type' }, $value: 'Termination' } },
        { ID: { attributes: { 'wd:type': 'Business_Process_Type' }, $value: 'Hire' } },
      ],
    })
    expect(result.output.effectiveThrough).toBe('2026-12-31T00:00:00.000Z')
  })

  it('finds a future-dated change by effective date alone, through now by default', async () => {
    const result = await executeWorkdayListWorkers({
      ...CREDENTIALS,
      effectiveSince: '2026-11-30T12:00:00Z',
    })

    const criteria = firstCallArgs(clientMocks.Get_WorkersAsync).Request_Criteria as Record<
      string,
      unknown
    >
    expect(criteria.Transaction_Log_Criteria_Data).toEqual({
      Transaction_Date_Range_Data: {
        Effective_From: '2026-11-30T12:00:00.000Z',
        Effective_Through: NOW,
      },
    })
    expect(result.output.effectiveThrough).toBe(NOW)
    expect(result.output).not.toHaveProperty('changedThrough')
  })

  it('rejects an effective-date window without a start or ending before it starts', async () => {
    await expect(
      executeWorkdayListWorkers({ ...CREDENTIALS, effectiveThrough: '2026-11-02' })
    ).rejects.toThrow(/effectiveSince is required/)
    await expect(
      executeWorkdayListWorkers({ ...CREDENTIALS, effectiveSince: '2026-12-15' })
    ).rejects.toThrow(/effectiveSince must not be later than effectiveThrough/)
    await expect(
      executeWorkdayListWorkers({ ...CREDENTIALS, effectiveSince: 'next friday' })
    ).rejects.toThrow(/effectiveSince must be an ISO 8601/)
    expect(clientMocks.Get_WorkersAsync).not.toHaveBeenCalled()
  })

  it('rejects a changed-since that is not a date instead of listing every worker', async () => {
    await expect(
      executeWorkdayListWorkers({ ...CREDENTIALS, changedSince: 'last tuesday' })
    ).rejects.toThrow(/ISO 8601/)
    await expect(
      executeWorkdayListWorkers({ ...CREDENTIALS, changedThrough: '2026-11-02' })
    ).rejects.toThrow(/changedSince is required/)
    expect(clientMocks.Get_WorkersAsync).not.toHaveBeenCalled()
  })

  it('looks up a contingent worker by Contingent_Worker_ID', async () => {
    await executeWorkdayGetWorker({
      ...CREDENTIALS,
      workerId: 'C-100',
      workerIdType: 'Contingent_Worker_ID',
    })

    expect(firstCallArgs(clientMocks.Get_WorkersAsync).Request_References).toEqual({
      Worker_Reference: {
        ID: { attributes: { 'wd:type': 'Contingent_Worker_ID' }, $value: 'C-100' },
      },
    })
  })
})
