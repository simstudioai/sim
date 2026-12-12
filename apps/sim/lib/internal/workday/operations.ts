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
 * Workday rejects an `Updated_Through` later than its own clock, so a window ends at most this far
 * back.
 */
const CHANGED_THROUGH_LAG_MS = 60_000

/**
 * An ISO 8601 date or date-time as the UTC `xsd:dateTime` Workday expects; a value without an
 * offset is read as UTC. Throws a 400 for anything else.
 */
function toWorkdayDateTime(value: string, field: string): string {
  const trimmed = value.trim()
  const withZone = /T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(trimmed) ? `${trimmed}Z` : trimmed
  const date = new Date(withZone)
  if (!/^\d{4}-\d{2}-\d{2}(T|$)/.test(trimmed) || Number.isNaN(date.getTime())) {
    throw new WorkdayOperationError(`${field} must be an ISO 8601 date or date-time`, 400)
  }
  return date.toISOString()
}

/**
 * The Get_Workers request for one page of List Workers. The list filters become `Request_Criteria`,
 * children in `Worker_Request_Criteria` order (Human_Resources v45.2), left out when none is set.
 * A changed-since window searches the transaction log by entry time (`Updated_From` and
 * `Updated_Through`, both required by Workday). The window ends at most a minute ago, and its end
 * is returned so the next poll, or the next page, can reuse it.
 */
function workerListRequest(input: WorkdayListWorkersBody): {
  changedThrough: string | undefined
  forPage: (page: number, count: number) => Record<string, unknown>
} {
  const criteria: Record<string, unknown> = {}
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
    criteria.Transaction_Log_Criteria_Data = {
      Transaction_Date_Range_Data: { Updated_From: changedFrom, Updated_Through: changedThrough },
    }
  }
  if (input.activeOnly) criteria.Exclude_Inactive_Workers = true
  if (input.workerType === 'contingent') criteria.Exclude_Employees = true
  if (input.workerType === 'employees') criteria.Exclude_Contingent_Workers = true
  return {
    changedThrough,
    forPage: (page, count) => ({
      Request_Criteria: Object.keys(criteria).length > 0 ? criteria : undefined,
      Response_Filter: { Page: page, Count: count },
      Response_Group: {
        Include_Reference: true,
        Include_Personal_Information: true,
        Include_Employment_Information: true,
        Include_Management_Chain_Data: input.includeManagementChain || undefined,
      },
    }),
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
  const limit = responseFilterCount(input.limit)
  const offset = input.offset ?? 0
  const page = offset > 0 ? Math.floor(offset / limit) + 1 : 1
  const [result] = await client.Get_WorkersAsync(request.forPage(page, limit))
  signal?.throwIfAborted()
  const workers = normalizeSoapArray(
    result?.Response_Data?.Worker as WorkdayWorkerSoap | WorkdayWorkerSoap[] | undefined
  ).map(workerSummary)
  const total = parseSoapNumber(result?.Response_Results?.Total_Results) ?? workers.length
  return {
    success: true as const,
    output: {
      workers,
      total,
      ...(request.changedThrough ? { changedThrough: request.changedThrough } : {}),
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
  const limit = responseFilterCount(input.limit)
  const offset = input.offset ?? 0
  const page = offset > 0 ? Math.floor(offset / limit) + 1 : 1
  const [result] = await client.Get_OrganizationsAsync({
    Request_Criteria: input.type
      ? {
          Organization_Type_Reference: {
            ID: { attributes: { 'wd:type': 'Organization_Type_ID' }, $value: input.type },
          },
        }
      : undefined,
    Response_Filter: { Page: page, Count: limit },
    Response_Group: { Include_Hierarchy_Data: true },
  })
  signal?.throwIfAborted()
  const organizations = normalizeSoapArray(
    result?.Response_Data?.Organization as
      | WorkdayOrganizationSoap
      | WorkdayOrganizationSoap[]
      | undefined
  ).map((organization) => {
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
  const total = parseSoapNumber(result?.Response_Results?.Total_Results) ?? organizations.length
  return { success: true as const, output: { organizations, total } }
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
