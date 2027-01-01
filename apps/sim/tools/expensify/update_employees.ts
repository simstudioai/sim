import { toBooleanFromInput, toBooleanOrNull, toNumberOrNull } from '@sim/utils/coerce'
import { filterUndefined, toRecord } from '@sim/utils/object'
import type {
  ExpensifyUpdateEmployeesParams,
  ExpensifyUpdateEmployeesResponse,
} from '@/tools/expensify/types'
import {
  EXPENSIFY_AUTH_PARAMS,
  EXPENSIFY_ERROR_EXTRACTOR,
  EXPENSIFY_OAUTH,
  expensifyEmailAction,
  expensifyObjectArray,
  expensifyRecords,
  expensifyRequest,
  optionalExpensifyText,
  readExpensifyReply,
} from '@/tools/expensify/utils'
import type { ToolConfig } from '@/tools/types'

const ROLES = new Set([
  'user',
  'auditor',
  'admin',
  'cardAdmin',
  'integrationAdmin',
  'paymentsAdmin',
  'peopleAdmin',
  'approveOnly',
  'guest',
])

const PRIMARY_POLICY_MODES = new Set(['none', 'new_employees', 'all_employees'])

function optionalRole(value: unknown, label: string): string | undefined {
  const role = optionalExpensifyText(value)
  if (role !== undefined && !ROLES.has(role)) {
    throw new Error(`${label} must be one of ${[...ROLES].join(', ')}`)
  }
  return role
}

function gracePeriodDays(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const days = Number(value)
  if (!Number.isInteger(days) || days < 0 || days > 90) {
    throw new Error('Terminated grace period must be a whole number of days from 0 to 90')
  }
  return days
}

/** https://integrations.expensify.com/Integration-Server/doc/employeeUpdater/ */
export const expensifyUpdateEmployeesTool: ToolConfig<
  ExpensifyUpdateEmployeesParams,
  ExpensifyUpdateEmployeesResponse
> = {
  id: 'expensify_update_employees',
  name: 'Expensify Update Employees',
  description:
    'Add, update, or remove policy members in Expensify from an employee list (the Advanced Employee Updater): set managers, roles, and extra policies, and remove terminated employees. Use a dry run to preview the changes.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: EXPENSIFY_ERROR_EXTRACTOR,
  oauth: EXPENSIFY_OAUTH,
  params: {
    ...EXPENSIFY_AUTH_PARAMS,
    employees: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'JSON array of employees. Each needs employeeEmail, managerEmail, policyID, and employeeID (a constant ID used to detect email changes), and may set firstName, lastName, role, approvesTo, approvalLimit, overLimitApprover, additionalPolicyIDs, additionalPolicyIDsRole, crossPolicyApproversRole, customField1, customField2, workerStatus, isTerminated, domainGroupID, defaultTags, and shouldRemoveFromUnassignedPolicies',
    },
    dryRun: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Preview the changes without making them',
    },
    setEmployeePrimaryPolicy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'When to make policyID the employee’s primary policy: none (default), new_employees, or all_employees',
    },
    shouldFixApprovalChains: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Invite managers, and their managers, to the policies where they approve reports. Defaults to true',
    },
    shouldSkipNotificationEmail: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Do not email employees who are invited to a policy',
    },
    fixFirstLevelManagersOnly: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'When fixing approval chains, invite only direct managers',
    },
    isPartialData: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Set when the list holds only some employees, so their managers are added even without their own rows',
    },
    defaultAdditionalPolicyIDRole: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Role on additionalPolicyIDs policies for employees without additionalPolicyIDsRole: user, auditor, admin, cardAdmin, integrationAdmin, paymentsAdmin, peopleAdmin, approveOnly, or guest',
    },
    defaultCrossPolicyApproverRole: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Role of approvers added to other policies when they have no crossPolicyApproversRole; same values as above',
    },
    terminatedGracePeriodDays: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Days to wait before removing an employee marked isTerminated, from 0 (default, at once) to 90',
    },
    emailRecipients: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated emails to send a summary of the changes to',
    },
  },
  request: expensifyRequest((params) => {
    const employees = expensifyObjectArray(params.employees, 'Employees', { required: true })
    const dryRun = toBooleanFromInput(params.dryRun)
    const setEmployeePrimaryPolicy = optionalExpensifyText(params.setEmployeePrimaryPolicy)
    if (
      setEmployeePrimaryPolicy !== undefined &&
      !PRIMARY_POLICY_MODES.has(setEmployeePrimaryPolicy)
    ) {
      throw new Error('Set primary policy must be none, new_employees, or all_employees')
    }
    const options = {
      setEmployeePrimaryPolicy,
      shouldFixApprovalChains: toBooleanFromInput(params.shouldFixApprovalChains),
      shouldSkipNotificationEmail: toBooleanFromInput(params.shouldSkipNotificationEmail),
      fixFirstLevelManagersOnly: toBooleanFromInput(params.fixFirstLevelManagersOnly),
      isPartialData: toBooleanFromInput(params.isPartialData),
      defaultAdditionalPolicyIDRole: optionalRole(
        params.defaultAdditionalPolicyIDRole,
        'Default additional policy role'
      ),
      defaultCrossPolicyApproverRole: optionalRole(
        params.defaultCrossPolicyApproverRole,
        'Default cross-policy approver role'
      ),
      terminatedGracePeriodDays: gracePeriodDays(params.terminatedGracePeriodDays),
    }
    const email = expensifyEmailAction(params.emailRecipients)
    return {
      job: {
        type: 'update',
        ...(dryRun === undefined ? {} : { 'dry-run': dryRun }),
        dataSource: 'request',
        inputSettings: { type: 'employees', entity: 'generic' },
        ...filterUndefined(options),
        ...(email ? { onFinish: [email] } : {}),
      },
      fields: { data: JSON.stringify(employees) },
    }
  }),
  transformResponse: async (response) => {
    const reply = await readExpensifyReply(response)
    const diff = toRecord(reply.diff)
    return {
      success: true,
      output: {
        dryRun: toBooleanOrNull(reply['dry-run']),
        updatedEmployeesCount: toNumberOrNull(reply.updatedEmployeesCount),
        diff: {
          diffToAdd: toRecord(diff.diffToAdd),
          diffToRemove: toRecord(diff.diffToRemove),
        },
        securityGroupEmployeesMap: toRecord(reply.securityGroupEmployeesMap),
        skippedEmployees: expensifyRecords(reply.skippedEmployees),
        roleAdjustments: expensifyRecords(reply.roleAdjustments),
        skippedMemberships: expensifyRecords(reply.skippedMemberships),
        pendingRemovals: expensifyRecords(reply.pendingRemovals),
      },
    }
  },
  outputs: {
    dryRun: {
      type: 'boolean',
      description: 'Whether this was a dry run that changed nothing',
      nullable: true,
    },
    updatedEmployeesCount: {
      type: 'number',
      description: 'Employees updated, or that would be in a dry run',
      nullable: true,
    },
    diff: {
      type: 'object',
      description: 'Employee emails invited to or removed from policies',
      properties: {
        diffToAdd: {
          type: 'object',
          description: 'Emails invited, keyed by policy ID',
          open: true,
        },
        diffToRemove: {
          type: 'object',
          description: 'Emails removed, keyed by policy ID',
          open: true,
        },
      },
    },
    securityGroupEmployeesMap: {
      type: 'object',
      description: 'Emails assigned to domain groups, keyed by domain group ID',
      open: true,
    },
    skippedEmployees: {
      type: 'array',
      description: 'Employees that could not be updated',
      items: {
        type: 'object',
        properties: {
          email: { type: 'string', description: 'Employee email' },
          reason: { type: 'string', description: 'Why the employee was skipped' },
        },
      },
    },
    roleAdjustments: {
      type: 'array',
      description: 'Memberships given another role than the one requested',
      items: {
        type: 'object',
        properties: {
          email: { type: 'string', description: 'Employee email' },
          policyID: { type: 'string', description: 'Policy ID' },
          requestedRole: { type: 'string', description: 'Role requested' },
          effectiveRole: { type: 'string', description: 'Role given' },
          reason: { type: 'string', description: 'Why the role changed' },
        },
      },
    },
    skippedMemberships: {
      type: 'array',
      description: 'Memberships skipped, such as on a personal policy',
      items: {
        type: 'object',
        properties: {
          email: { type: 'string', description: 'Employee email' },
          policyID: { type: 'string', description: 'Policy ID' },
          reason: { type: 'string', description: 'Why the membership was skipped' },
        },
      },
    },
    pendingRemovals: {
      type: 'array',
      description: 'Terminated employees not yet removed; empty when there are none',
      items: {
        type: 'object',
        properties: {
          email: { type: 'string', description: 'Employee email' },
          policyID: { type: 'string', description: 'Policy ID' },
          removeAfter: { type: 'string', description: 'When the employee will be removed' },
          reason: { type: 'string', description: 'Why the employee was not removed yet' },
        },
      },
    },
  },
}
