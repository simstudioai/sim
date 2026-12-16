import type {
  WorkdayAssignOnboardingBody,
  WorkdayChangeJobBody,
  WorkdayCreatePrehireBody,
  WorkdayGetCompensationBody,
  WorkdayGetOrganizationsBody,
  WorkdayGetWorkerBody,
  WorkdayHireBody,
  WorkdayListWorkersBody,
  WorkdayTerminateBody,
  WorkdayUpdateWorkerBody,
} from '@/lib/api/contracts/tools/workday'
import { parseUtcDateTime } from '@/lib/core/utils/utc-date-time'
import {
  createWorkdaySoapClient,
  extractRefId,
  normalizeSoapArray,
  parseSoapBoolean,
  parseSoapNumber,
  type WorkdayCompensationDataSoap,
  type WorkdayCompensationPlanSoap,
  type WorkdayOrganizationSoap,
  type WorkdayWorkerSoap,
  wdRef,
} from '@/lib/internal/workday/client'
import { WorkdayOperationError } from '@/lib/internal/workday/errors'

interface WorkdayCredentials {
  tenantUrl: string
  tenant: string
  username: string
  password: string
}

function createClient(
  input: WorkdayCredentials,
  service: Parameters<typeof createWorkdaySoapClient>[2],
  signal?: AbortSignal
) {
  signal?.throwIfAborted()
  return createWorkdaySoapClient(
    input.tenantUrl,
    input.tenant,
    service,
    input.username,
    input.password,
    signal
  )
}

function workerSummary(worker: WorkdayWorkerSoap) {
  const managementChainData = worker.Worker_Data?.Management_Chain_Data
  return {
    id: extractRefId(worker.Worker_Reference) ?? null,
    descriptor: worker.Worker_Descriptor ?? null,
    personalData: worker.Worker_Data?.Personal_Data ?? null,
    employmentData: worker.Worker_Data?.Employment_Data ?? null,
    ...(managementChainData === undefined ? {} : { managementChainData }),
  }
}

/**
 * Clamps a page size to the 1-999 range `Response_Filter.Count` accepts (Human_Resources
 * WSDL `Response_FilterType`), defaulting to 20 when the value is absent or not a number.
 */
function responseFilterCount(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return 20
  return Math.min(999, Math.max(1, Math.trunc(limit)))
}

/**
 * A paged `Response_Filter`, children in WSDL order. `As_Of_Entry_DateTime` is set only when a
 * mid-page offset may make one call read two pages, so both see the same result set; a
 * page-aligned request is unchanged.
 */
function pageResponseFilter(page: number, count: number, asOfEntryDateTime: string | undefined) {
  return asOfEntryDateTime === undefined
    ? { Page: page, Count: count }
    : { As_Of_Entry_DateTime: asOfEntryDateTime, Page: page, Count: count }
}

/**
 * Workday rejects an `Updated_Through` later than its own clock, so a window ends at most this far
 * back.
 */
const CHANGED_THROUGH_LAG_MS = 60_000

/** A date input as the UTC `xsd:dateTime` Workday expects. */
function toWorkdayDateTime(value: string, field: string): string {
  const date = parseUtcDateTime(value)
  if (!date) {
    throw new WorkdayOperationError(`${field} must be an ISO 8601 date or date-time`, 400)
  }
  return date.toISOString()
}

/**
 * The Get_Workers request for one page of List Workers. The list filters become `Request_Criteria`,
 * children in `Worker_Request_Criteria` order (Human_Resources v45.2), left out when none is set.
 *
 * The transaction log criteria, children in `Effective_And_Updated_DateTime_DataType` and
 * `Transaction_Log_CriteriaType` order:
 * - A changed-since window searches by entry time (`Updated_From` and `Updated_Through`, both
 *   required by Workday). It ends at most a minute ago.
 * - An effective-since window searches by effective date (`Effective_From` and
 *   `Effective_Through`, both required by Workday), so a change entered earlier but effective in
 *   the window, such as a future-dated termination, is found once it takes effect. It ends now
 *   unless set, and may end in the future.
 * - Transaction types keep only entries of those business process types.
 *
 * Each window's end is returned so the next poll, or the next page, can reuse it.
 */
function workerListRequest(input: WorkdayListWorkersBody): {
  changedThrough: string | undefined
  effectiveThrough: string | undefined
  forPage: (
    page: number,
    count: number,
    asOfEntryDateTime: string | undefined
  ) => Record<string, unknown>
} {
  const criteria: Record<string, unknown> = {}
  const dateRange: Record<string, string> = {}
  let changedThrough: string | undefined
  if (input.changedSince || input.changedThrough) {
    if (!input.changedSince) {
      throw new WorkdayOperationError('changedSince is required when changedThrough is set', 400)
    }
    const changedFrom = toWorkdayDateTime(input.changedSince, 'changedSince')
    const latest = new Date(Date.now() - CHANGED_THROUGH_LAG_MS).toISOString()
    if (changedFrom > latest) {
      throw new WorkdayOperationError('changedSince must be at least one minute in the past', 400)
    }
    const requested = input.changedThrough
      ? toWorkdayDateTime(input.changedThrough, 'changedThrough')
      : latest
    changedThrough = requested > latest ? latest : requested
    if (changedFrom > changedThrough) {
      throw new WorkdayOperationError('changedSince must not be later than changedThrough', 400)
    }
    dateRange.Updated_From = changedFrom
    dateRange.Updated_Through = changedThrough
  }
  let effectiveThrough: string | undefined
  if (input.effectiveSince || input.effectiveThrough) {
    if (!input.effectiveSince) {
      throw new WorkdayOperationError(
        'effectiveSince is required when effectiveThrough is set',
        400
      )
    }
    const effectiveFrom = toWorkdayDateTime(input.effectiveSince, 'effectiveSince')
    effectiveThrough = input.effectiveThrough
      ? toWorkdayDateTime(input.effectiveThrough, 'effectiveThrough')
      : new Date().toISOString()
    if (effectiveFrom > effectiveThrough) {
      throw new WorkdayOperationError(
        'effectiveSince must not be later than effectiveThrough (default: now)',
        400
      )
    }
    dateRange.Effective_From = effectiveFrom
    dateRange.Effective_Through = effectiveThrough
  }
  const transactionTypes = (input.transactionTypes ?? '')
    .split(',')
    .map((type) => type.trim())
    .filter(Boolean)
  if (Object.keys(dateRange).length > 0 || transactionTypes.length > 0) {
    criteria.Transaction_Log_Criteria_Data = {
      ...(Object.keys(dateRange).length > 0 ? { Transaction_Date_Range_Data: dateRange } : {}),
      ...(transactionTypes.length > 0
        ? {
            Transaction_Type_References: {
              Transaction_Type_Reference: transactionTypes.map((type) =>
                wdRef('Business_Process_Type', type)
              ),
            },
          }
        : {}),
    }
  }
  if (input.activeOnly) criteria.Exclude_Inactive_Workers = true
  if (input.workerType === 'contingent') criteria.Exclude_Employees = true
  if (input.workerType === 'employees') criteria.Exclude_Contingent_Workers = true
  return {
    changedThrough,
    effectiveThrough,
    forPage: (page, count, asOfEntryDateTime) => ({
      Request_Criteria: Object.keys(criteria).length > 0 ? criteria : undefined,
      Response_Filter: pageResponseFilter(page, count, asOfEntryDateTime),
      Response_Group: {
        Include_Reference: true,
        Include_Personal_Information: true,
        Include_Employment_Information: true,
        Include_Management_Chain_Data: input.includeManagementChain || undefined,
      },
    }),
  }
}

/**
 * Reads `limit` rows starting at `offset`. Workday pages only by `Page` and `Count`, so an offset
 * that is not a multiple of the page size starts mid-page: this reads that page and, unless it
 * is the last one, the next (never more than two), and slices out the requested rows.
 *
 * A read that may span two pages passes both the same `As_Of_Entry_DateTime`, so rows entered
 * between the reads cannot shift the page boundary. It is one minute before the call, the same
 * margin as `CHANGED_THROUGH_LAG_MS`, so Sim's clock running ahead of Workday's cannot name a
 * future moment. It is never a changed-since window's end: the window's criteria already choose
 * the rows, and reading them as of now keeps the data the same as a page-aligned read's. A
 * page-aligned offset reads one page and passes none.
 */
async function readOffsetWindow<T>(
  limit: number | undefined,
  offset: number | undefined,
  readPage: (
    page: number,
    count: number,
    asOfEntryDateTime: string | undefined
  ) => Promise<{ items: T[]; total: number | null }>
): Promise<{ items: T[]; total: number | null }> {
  const count = responseFilterCount(limit)
  const start =
    offset !== undefined && Number.isFinite(offset) && offset > 0 ? Math.trunc(offset) : 0
  const page = Math.floor(start / count) + 1
  const skip = start % count
  const asOfEntryDateTime =
    skip === 0 ? undefined : new Date(Date.now() - CHANGED_THROUGH_LAG_MS).toISOString()
  const first = await readPage(page, count, asOfEntryDateTime)
  const firstIsLast =
    first.items.length < count || (first.total !== null && page * count >= first.total)
  if (skip === 0 || firstIsLast) {
    return { items: first.items.slice(skip), total: first.total }
  }
  const next = await readPage(page + 1, count, asOfEntryDateTime)
  return {
    items: [...first.items.slice(skip), ...next.items.slice(0, skip)],
    total: first.total ?? next.total,
  }
}

export async function executeWorkdayGetWorker(input: WorkdayGetWorkerBody, signal?: AbortSignal) {
  const client = await createClient(input, 'humanResources', signal)
  const [result] = await client.Get_WorkersAsync({
    Request_References: {
      Worker_Reference: {
        ID: {
          attributes: { 'wd:type': input.workerIdType ?? 'Employee_ID' },
          $value: input.workerId,
        },
      },
    },
    Response_Group: {
      Include_Reference: true,
      Include_Personal_Information: true,
      Include_Employment_Information: true,
      Include_Compensation: true,
      Include_Organizations: true,
      Include_Management_Chain_Data: input.includeManagementChain || undefined,
    },
  })
  signal?.throwIfAborted()
  const worker =
    normalizeSoapArray(
      result?.Response_Data?.Worker as WorkdayWorkerSoap | WorkdayWorkerSoap[] | undefined
    )[0] ?? null
  return {
    success: true as const,
    output: {
      worker: worker
        ? {
            ...workerSummary(worker),
            compensationData: worker.Worker_Data?.Compensation_Data ?? null,
            organizationData: worker.Worker_Data?.Organization_Data ?? null,
          }
        : null,
    },
  }
}

export async function executeWorkdayListWorkers(
  input: WorkdayListWorkersBody,
  signal?: AbortSignal
) {
  const request = workerListRequest(input)
  const client = await createClient(input, 'humanResources', signal)
  const { items: workers, total } = await readOffsetWindow(
    input.limit,
    input.offset,
    async (page, count, asOfEntryDateTime) => {
      const [result] = await client.Get_WorkersAsync(
        request.forPage(page, count, asOfEntryDateTime)
      )
      signal?.throwIfAborted()
      return {
        items: normalizeSoapArray(
          result?.Response_Data?.Worker as WorkdayWorkerSoap | WorkdayWorkerSoap[] | undefined
        ).map(workerSummary),
        total: parseSoapNumber(result?.Response_Results?.Total_Results),
      }
    }
  )
  return {
    success: true as const,
    output: {
      workers,
      total: total ?? workers.length,
      ...(request.changedThrough ? { changedThrough: request.changedThrough } : {}),
      ...(request.effectiveThrough ? { effectiveThrough: request.effectiveThrough } : {}),
    },
  }
}

export async function executeWorkdayCreatePrehire(
  input: WorkdayCreatePrehireBody,
  signal?: AbortSignal
) {
  if (!input.email && !input.phoneNumber && !input.address) {
    throw new WorkdayOperationError(
      'At least one contact method (email, phone, or address) is required',
      400
    )
  }
  const parts = input.legalName.trim().split(/\s+/)
  const firstName = parts[0] ?? ''
  const lastName = parts.length > 1 ? parts.slice(1).join(' ') : ''
  if (!lastName) {
    throw new WorkdayOperationError('Legal name must include both a first name and last name', 400)
  }

  const countryCode = input.countryCode ?? 'US'
  const workUsageData = {
    attributes: { 'wd:Public': 'true' },
    Type_Data: { Type_Reference: wdRef('Communication_Usage_Type_ID', 'WORK') },
  }
  const contactData: Record<string, unknown> = {}
  if (input.address) {
    contactData.Address_Data = [
      {
        Country_Reference: wdRef('ISO_3166-1_Alpha-2_Code', countryCode),
        Address_Line_Data: { attributes: { 'wd:Type': 'ADDRESS_LINE_1' }, $value: input.address },
        Usage_Data: workUsageData,
      },
    ]
  }
  if (input.phoneNumber) {
    contactData.Phone_Data = [
      {
        Phone_Number: input.phoneNumber,
        Phone_Device_Type_Reference: wdRef('Phone_Device_Type_ID', 'Landline'),
        Usage_Data: workUsageData,
      },
    ]
  }
  if (input.email) {
    contactData.Email_Address_Data = [{ Email_Address: input.email, Usage_Data: workUsageData }]
  }

  const client = await createClient(input, 'recruiting', signal)
  const [result] = await client.Put_ApplicantAsync({
    Applicant_Data: {
      Personal_Data: {
        Name_Data: {
          Legal_Name_Data: {
            Name_Detail_Data: {
              Country_Reference: wdRef('ISO_3166-1_Alpha-2_Code', countryCode),
              First_Name: firstName,
              Last_Name: lastName,
            },
          },
        },
        Contact_Data: contactData,
      },
    },
  })
  signal?.throwIfAborted()
  const applicantRef = result?.Applicant_Reference
  return {
    success: true as const,
    output: {
      preHireId: extractRefId(applicantRef),
      descriptor: applicantRef?.attributes?.Descriptor ?? null,
    },
  }
}

export async function executeWorkdayHire(input: WorkdayHireBody, signal?: AbortSignal) {
  const client = await createClient(input, 'staffing', signal)
  const [result] = await client.Hire_EmployeeAsync({
    Business_Process_Parameters: { Auto_Complete: true, Run_Now: true },
    Hire_Employee_Data: {
      Applicant_Reference: wdRef('Applicant_ID', input.preHireId),
      Position_Reference: wdRef('Position_ID', input.positionId),
      Hire_Date: input.hireDate,
      Hire_Employee_Event_Data: {
        Employee_Type_Reference: wdRef('Employee_Type_ID', input.employeeType ?? 'Regular'),
        First_Day_of_Work: input.hireDate,
        Position_Details: {},
      },
    },
  })
  signal?.throwIfAborted()
  const employeeRef = result?.Employee_Reference
  return {
    success: true as const,
    output: {
      workerId: extractRefId(employeeRef),
      employeeId: extractRefId(employeeRef),
      eventId: extractRefId(result?.Event_Reference),
      hireDate: input.hireDate,
    },
  }
}

export async function executeWorkdayUpdateWorker(
  input: WorkdayUpdateWorkerBody,
  signal?: AbortSignal
) {
  const client = await createClient(input, 'humanResources', signal)
  const [result] = await client.Change_Personal_InformationAsync({
    Business_Process_Parameters: { Auto_Complete: true, Run_Now: true },
    Change_Personal_Information_Data: {
      Person_Reference: wdRef('Employee_ID', input.workerId),
      Personal_Information_Data: input.fields,
    },
  })
  signal?.throwIfAborted()
  return {
    success: true as const,
    output: {
      eventId: extractRefId(result?.Personal_Information_Change_Event_Reference),
      workerId: input.workerId,
    },
  }
}

export async function executeWorkdayAssignOnboarding(
  input: WorkdayAssignOnboardingBody,
  signal?: AbortSignal
) {
  const client = await createClient(input, 'humanResources', signal)
  const [result] = await client.Put_Onboarding_Plan_AssignmentAsync({
    Onboarding_Plan_Assignment_Data: {
      Onboarding_Plan_Reference: wdRef('Onboarding_Plan_ID', input.onboardingPlanId),
      Person_Reference: wdRef('WID', input.workerId),
      Action_Event_Reference: wdRef('WID', input.actionEventId),
      Assignment_Effective_Moment: new Date().toISOString(),
      Active: true,
    },
  })
  signal?.throwIfAborted()
  return {
    success: true as const,
    output: {
      assignmentId: extractRefId(result?.Onboarding_Plan_Assignment_Reference),
      workerId: input.workerId,
      planId: input.onboardingPlanId,
    },
  }
}

export async function executeWorkdayGetOrganizations(
  input: WorkdayGetOrganizationsBody,
  signal?: AbortSignal
) {
  const client = await createClient(input, 'humanResources', signal)
  const { items, total } = await readOffsetWindow(
    input.limit,
    input.offset,
    async (page, count, asOfEntryDateTime) => {
      const [result] = await client.Get_OrganizationsAsync({
        Request_Criteria: input.type
          ? {
              Organization_Type_Reference: {
                ID: { attributes: { 'wd:type': 'Organization_Type_ID' }, $value: input.type },
              },
            }
          : undefined,
        Response_Filter: pageResponseFilter(page, count, asOfEntryDateTime),
        Response_Group: { Include_Hierarchy_Data: true },
      })
      signal?.throwIfAborted()
      return {
        items: normalizeSoapArray(
          result?.Response_Data?.Organization as
            | WorkdayOrganizationSoap
            | WorkdayOrganizationSoap[]
            | undefined
        ),
        total: parseSoapNumber(result?.Response_Results?.Total_Results),
      }
    }
  )
  const organizations = items.map((organization) => {
    const inactive = parseSoapBoolean(organization.Organization_Data?.Inactive)
    return {
      id: extractRefId(organization.Organization_Reference) ?? null,
      descriptor:
        organization.Organization_Reference?.attributes?.Descriptor ??
        organization.Organization_Data?.Name ??
        null,
      type: extractRefId(organization.Organization_Data?.Organization_Type_Reference) ?? null,
      subtype: extractRefId(organization.Organization_Data?.Organization_Subtype_Reference) ?? null,
      isActive: inactive == null ? null : !inactive,
    }
  })
  return {
    success: true as const,
    output: { organizations, total: total ?? organizations.length },
  }
}

export async function executeWorkdayChangeJob(input: WorkdayChangeJobBody, signal?: AbortSignal) {
  const changeJobDetailData: Record<string, unknown> = {
    Reason_Reference: wdRef('Change_Job_Subcategory_ID', input.reason),
  }
  if (input.newSupervisoryOrgId) {
    changeJobDetailData.Supervisory_Organization_Reference = wdRef(
      'Organization_Reference_ID',
      input.newSupervisoryOrgId
    )
  }
  if (input.newPositionId) {
    changeJobDetailData.Proposed_Position_Reference = wdRef('Position_ID', input.newPositionId)
  }
  const jobDetailsData: Record<string, unknown> = {}
  if (input.newJobProfileId) {
    jobDetailsData.Job_Profile_Reference = wdRef('Job_Profile_ID', input.newJobProfileId)
  }
  if (input.newLocationId) {
    jobDetailsData.Location_Reference = wdRef('Location_ID', input.newLocationId)
  }
  if (Object.keys(jobDetailsData).length > 0) {
    changeJobDetailData.Job_Details_Data = jobDetailsData
  }

  const client = await createClient(input, 'staffing', signal)
  const [result] = await client.Change_JobAsync({
    Business_Process_Parameters: { Auto_Complete: true, Run_Now: true },
    Change_Job_Data: {
      Worker_Reference: wdRef('Employee_ID', input.workerId),
      Effective_Date: input.effectiveDate,
      Change_Job_Detail_Data: changeJobDetailData,
    },
  })
  signal?.throwIfAborted()
  return {
    success: true as const,
    output: {
      eventId: extractRefId(result?.Event_Reference),
      workerId: input.workerId,
      effectiveDate: input.effectiveDate,
    },
  }
}

export async function executeWorkdayGetCompensation(
  input: WorkdayGetCompensationBody,
  signal?: AbortSignal
) {
  const client = await createClient(input, 'humanResources', signal)
  const [result] = await client.Get_WorkersAsync({
    Request_References: {
      Worker_Reference: {
        ID: { attributes: { 'wd:type': 'Employee_ID' }, $value: input.workerId },
      },
    },
    Response_Group: { Include_Reference: true, Include_Compensation: true },
  })
  signal?.throwIfAborted()
  const worker =
    normalizeSoapArray(
      result?.Response_Data?.Worker as WorkdayWorkerSoap | WorkdayWorkerSoap[] | undefined
    )[0] ?? null
  const compensationData = worker?.Worker_Data?.Compensation_Data
  const mapPlan = (plan: WorkdayCompensationPlanSoap) => ({
    id: extractRefId(plan.Compensation_Plan_Reference) ?? null,
    planName: plan.Compensation_Plan_Reference?.attributes?.Descriptor ?? null,
    amount:
      parseSoapNumber(plan.Amount) ??
      parseSoapNumber(plan.Per_Unit_Amount) ??
      parseSoapNumber(plan.Individual_Target_Amount) ??
      parseSoapNumber(plan.Target_Amount) ??
      null,
    currency: extractRefId(plan.Currency_Reference) ?? null,
    frequency: extractRefId(plan.Frequency_Reference) ?? null,
  })
  const planTypeKeys: (keyof WorkdayCompensationDataSoap)[] = [
    'Salary_and_Hourly_Data',
    'Unit_Salary_Plan_Data',
    'Allowance_Plan_Data',
    'Unit_Allowance_Plan_Data',
    'Bonus_Plan_Data',
    'Commission_Plan_Data',
    'Stock_Plan_Data',
    'Period_Salary_Plan_Data',
  ]
  const compensationPlans = planTypeKeys.flatMap((key) =>
    normalizeSoapArray(compensationData?.[key]).map(mapPlan)
  )
  return { success: true as const, output: { compensationPlans } }
}

export async function executeWorkdayTerminate(input: WorkdayTerminateBody, signal?: AbortSignal) {
  const client = await createClient(input, 'staffing', signal)
  const [result] = await client.Terminate_EmployeeAsync({
    Business_Process_Parameters: { Auto_Complete: true, Run_Now: true },
    Terminate_Employee_Data: {
      Employee_Reference: wdRef('Employee_ID', input.workerId),
      Termination_Date: input.terminationDate,
      Terminate_Event_Data: {
        Last_Day_of_Work: input.lastDayOfWork ?? input.terminationDate,
        Primary_Reason_Reference: wdRef('Termination_Subcategory_ID', input.reason),
        Notification_Date: input.notificationDate ?? input.terminationDate,
      },
    },
  })
  signal?.throwIfAborted()
  return {
    success: true as const,
    output: {
      eventId: extractRefId(result?.Event_Reference),
      workerId: input.workerId,
      terminationDate: input.terminationDate,
    },
  }
}
