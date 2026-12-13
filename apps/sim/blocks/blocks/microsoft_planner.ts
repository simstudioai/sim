import { MicrosoftPlannerIcon } from '@/components/icons'
import { getScopesForService } from '@/lib/oauth/utils'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { mapperOperation, toolCallArg } from '@/blocks/utils'

interface MicrosoftPlannerBlockParams {
  oauthCredential: string
  accessToken?: string
  planId?: string
  taskId?: string
  bucketId?: string
  groupId?: string
  title?: string
  name?: string
  description?: string
  dueDateTime?: string
  startDateTime?: string
  assigneeUserId?: string
  priority?: number
  percentComplete?: number
  etag?: string
  checklist?: string
  references?: string
  previewType?: string
  appliedCategories?: string
  categoryDescriptions?: string
  sharedWith?: string
  removeAssigneeIds?: string | string[]
  addChecklistItems?: string | string[]
  checkChecklistItemIds?: string | string[]
  uncheckChecklistItemIds?: string | string[]
  removeChecklistItemIds?: string | string[]
  [key: string]: string | string[] | number | boolean | undefined
}

/**
 * A list field as typed on the canvas (a comma- or newline-separated string) or passed by a tool
 * call (an array of strings); undefined when blank. The tool parses either form.
 */
function listFieldValue(value: unknown): string | string[] | undefined {
  if (typeof value === 'string') return value.trim() || undefined
  if (Array.isArray(value)) {
    const entries = value
      .filter((entry) => typeof entry === 'string' || typeof entry === 'number')
      .map(String)
    return entries.length > 0 ? entries : undefined
  }
  return undefined
}

/**
 * Canonical basic/advanced pairs for the card sentences below. Listing both
 * members is what keeps a sentence working for an advanced-mode user, who has
 * only the manual field filled.
 */
const PLAN_FIELD = ['planSelector', 'planId'] as const
const READ_TASK_FIELD = ['taskSelector', 'manualReadTaskId'] as const

export const MicrosoftPlannerBlock: BlockConfig = {
  type: 'microsoft_planner',
  name: 'Microsoft Planner',
  description: 'Manage tasks, plans, and buckets in Microsoft Planner',
  authMode: AuthMode.OAuth,
  longDescription:
    'Manage tasks, plans, buckets, and task details including checklists and references.',
  docsLink: 'https://docs.sim.ai/integrations/microsoft_planner',
  category: 'tools',
  integrationType: IntegrationType.Productivity,
  bgColor: '#FFFFFF',
  icon: MicrosoftPlannerIcon,
  canvasPresentation: {
    defaultTitle: 'Microsoft Planner',
    sentences: {
      byOperation: {
        read_task: [
          'Read tasks',
          { text: ', in plan', field: PLAN_FIELD },
          { text: ', in bucket', field: 'readBucketId' },
          { text: ', limited to task', field: READ_TASK_FIELD },
        ],
        create_task: [
          { text: 'Create task', field: 'title', core: true },
          { text: 'in plan', field: PLAN_FIELD, core: true },
          { text: ', due', field: 'dueDateTime' },
        ],
        update_task: [
          { text: 'Update task', field: 'updateTaskId', core: true },
          { text: ', setting title to', field: 'title' },
          { text: ', due', field: 'dueDateTime' },
        ],
        delete_task: [{ text: 'Delete task', field: 'updateTaskId', core: true }],
        list_plans: ['List plans', { text: 'owned by group', field: 'listPlansGroupId' }],
        read_plan: [{ text: 'Read plan', field: PLAN_FIELD, core: true }],
        create_plan: [
          { text: 'Create plan', field: 'planTitle', core: true },
          { text: 'under group', field: 'groupId' },
        ],
        update_plan: [
          { text: 'Rename plan', field: PLAN_FIELD, core: true },
          { text: 'to', field: 'planTitle' },
        ],
        get_plan_details: [
          { text: 'Read category labels and sharing for plan', field: PLAN_FIELD, core: true },
        ],
        update_plan_details: [
          {
            text: 'Update category labels and sharing for plan',
            field: PLAN_FIELD,
            core: true,
          },
        ],
        delete_plan: [{ text: 'Delete plan', field: PLAN_FIELD, core: true }],
        list_buckets: [{ text: 'List buckets in plan', field: PLAN_FIELD, core: true }],
        read_bucket: [{ text: 'Read bucket', field: 'bucketIdForRead', core: true }],
        create_bucket: [
          { text: 'Create bucket', field: 'name', core: true },
          { text: 'in plan', field: PLAN_FIELD },
        ],
        update_bucket: [
          { text: 'Rename bucket', field: 'bucketIdForRead', core: true },
          { text: 'to', field: 'name' },
        ],
        delete_bucket: [{ text: 'Delete bucket', field: 'bucketIdForRead', core: true }],
        get_task_details: [
          {
            text: 'Read the checklist and references of task',
            field: 'updateTaskId',
            core: true,
          },
        ],
        update_task_details: [
          {
            text: 'Update the description and checklist of task',
            field: 'updateTaskId',
            core: true,
          },
        ],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Read Task', id: 'read_task' },
        { label: 'Create Task', id: 'create_task' },
        { label: 'Update Task', id: 'update_task' },
        { label: 'Delete Task', id: 'delete_task' },
        { label: 'List Plans', id: 'list_plans' },
        { label: 'Read Plan', id: 'read_plan' },
        { label: 'Create Plan', id: 'create_plan' },
        { label: 'Update Plan', id: 'update_plan' },
        { label: 'Get Plan Details', id: 'get_plan_details' },
        { label: 'Update Plan Details', id: 'update_plan_details' },
        { label: 'Delete Plan', id: 'delete_plan' },
        { label: 'List Buckets', id: 'list_buckets' },
        { label: 'Read Bucket', id: 'read_bucket' },
        { label: 'Create Bucket', id: 'create_bucket' },
        { label: 'Update Bucket', id: 'update_bucket' },
        { label: 'Delete Bucket', id: 'delete_bucket' },
        { label: 'Get Task Details', id: 'get_task_details' },
        { label: 'Update Task Details', id: 'update_task_details' },
      ],
      value: () => 'read_task',
    },
    {
      id: 'credential',
      title: 'Microsoft Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      serviceId: 'microsoft-planner',
      requiredScopes: getScopesForService('microsoft-planner'),
      placeholder: 'Select Microsoft account',
    },
    {
      id: 'manualCredential',
      title: 'Microsoft Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
    },

    {
      id: 'planSelector',
      title: 'Plan',
      type: 'project-selector',
      canonicalParamId: 'planId',
      serviceId: 'microsoft-planner',
      selectorKey: 'microsoft.planner.plans',
      placeholder: 'Select a plan',
      dependsOn: ['credential'],
      mode: 'basic',
      condition: {
        field: 'operation',
        value: [
          'create_task',
          'read_task',
          'read_plan',
          'list_buckets',
          'create_bucket',
          'update_plan',
          'delete_plan',
          'get_plan_details',
          'update_plan_details',
        ],
      },
      required: {
        field: 'operation',
        value: [
          'read_plan',
          'list_buckets',
          'create_bucket',
          'create_task',
          'update_plan',
          'delete_plan',
          'get_plan_details',
          'update_plan_details',
        ],
      },
    },

    {
      id: 'planId',
      title: 'Plan ID',
      type: 'short-input',
      canonicalParamId: 'planId',
      placeholder: 'Enter the plan ID',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [
          'create_task',
          'read_task',
          'read_plan',
          'list_buckets',
          'create_bucket',
          'update_plan',
          'delete_plan',
          'get_plan_details',
          'update_plan_details',
        ],
      },
      required: {
        field: 'operation',
        value: [
          'read_plan',
          'list_buckets',
          'create_bucket',
          'create_task',
          'update_plan',
          'delete_plan',
          'get_plan_details',
          'update_plan_details',
        ],
      },
      dependsOn: ['credential'],
    },

    {
      id: 'taskSelector',
      title: 'Task ID',
      type: 'file-selector',
      placeholder: 'Select a task',
      serviceId: 'microsoft-planner',
      selectorKey: 'microsoft.planner',
      condition: { field: 'operation', value: ['read_task'] },
      dependsOn: ['credential', 'planSelector'],
      mode: 'basic',
      canonicalParamId: 'readTaskId',
    },

    {
      id: 'manualReadTaskId',
      title: 'Manual Task ID',
      type: 'short-input',
      placeholder: 'Enter the task ID',
      condition: { field: 'operation', value: ['read_task'] },
      dependsOn: ['credential', 'planId'],
      mode: 'advanced',
      canonicalParamId: 'readTaskId',
    },

    // Task ID for update/delete operations (no basic/advanced split, just one input)
    {
      id: 'updateTaskId',
      title: 'Task ID',
      type: 'short-input',
      placeholder: 'Enter the task ID',
      condition: {
        field: 'operation',
        value: ['update_task', 'delete_task', 'get_task_details', 'update_task_details'],
      },
      required: true,
      dependsOn: ['credential'],
    },

    {
      id: 'readBucketId',
      title: 'Bucket ID',
      type: 'short-input',
      placeholder: 'Enter a bucket ID to read only its tasks (optional)',
      condition: { field: 'operation', value: ['read_task'] },
      dependsOn: ['credential'],
    },

    {
      id: 'bucketIdForRead',
      title: 'Bucket ID',
      type: 'short-input',
      placeholder: 'Enter the bucket ID',
      condition: { field: 'operation', value: ['read_bucket', 'update_bucket', 'delete_bucket'] },
      required: true,
      dependsOn: ['credential'],
    },

    {
      id: 'etag',
      title: 'ETag',
      type: 'short-input',
      placeholder: 'Etag of the item',
      required: true,
      condition: {
        field: 'operation',
        value: [
          'update_task',
          'delete_task',
          'update_bucket',
          'delete_bucket',
          'update_task_details',
          'update_plan',
          'update_plan_details',
          'delete_plan',
        ],
      },
      dependsOn: ['credential'],
    },

    {
      id: 'title',
      title: 'Task Title',
      type: 'short-input',
      placeholder: 'Enter the task title',
      condition: { field: 'operation', value: ['create_task', 'update_task'] },
      required: { field: 'operation', value: 'create_task' },
    },

    {
      id: 'name',
      title: 'Bucket Name',
      type: 'short-input',
      placeholder: 'Enter the bucket name',
      condition: { field: 'operation', value: ['create_bucket', 'update_bucket'] },
      required: { field: 'operation', value: 'create_bucket' },
    },

    // Description for task details (Microsoft Planner tasks store description on the
    // task details resource, not the task itself, so this only applies to update_task_details)
    {
      id: 'description',
      title: 'Description',
      type: 'long-input',
      placeholder: 'Enter task description',
      condition: { field: 'operation', value: ['update_task_details'] },
    },

    {
      id: 'dueDateTime',
      title: 'Due Date',
      type: 'short-input',
      placeholder: 'Enter due date in ISO 8601 format (e.g., 2024-12-31T23:59:59Z)',
      condition: { field: 'operation', value: ['create_task', 'update_task'] },
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp based on the user's description for Microsoft Planner task due date.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SSZ (UTC timezone).
Examples:
- "tomorrow" -> Calculate tomorrow's date at 23:59:59Z
- "next Friday" -> Calculate the next Friday at 17:00:00Z
- "end of the month" -> Calculate the last day of the current month at 23:59:59Z
- "in 3 days" -> Calculate 3 days from now at 17:00:00Z

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the due date (e.g., "next Friday", "end of the month")...',
        generationType: 'timestamp',
      },
    },

    {
      id: 'startDateTime',
      title: 'Start Date',
      type: 'short-input',
      placeholder: 'Enter start date in ISO 8601 format (optional)',
      mode: 'advanced',
      condition: { field: 'operation', value: ['create_task', 'update_task'] },
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp based on the user's description for Microsoft Planner task start date.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SSZ (UTC timezone).
Examples:
- "today" -> Calculate today's date at 09:00:00Z
- "next Monday" -> Calculate the next Monday at 09:00:00Z
- "beginning of next week" -> Calculate the next Monday at 09:00:00Z
- "tomorrow morning" -> Calculate tomorrow's date at 09:00:00Z

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the start date (e.g., "next Monday", "tomorrow morning")...',
        generationType: 'timestamp',
      },
    },

    {
      id: 'assigneeUserId',
      title: 'Assignee User ID',
      type: 'short-input',
      placeholder: 'Enter the user ID to assign this task to (optional)',
      condition: { field: 'operation', value: ['create_task', 'update_task'] },
    },

    {
      id: 'removeAssigneeIds',
      title: 'Unassign User IDs',
      type: 'short-input',
      placeholder: 'Comma-separated user IDs to unassign (optional)',
      mode: 'advanced',
      condition: { field: 'operation', value: ['update_task'] },
    },

    {
      id: 'bucketId',
      title: 'Bucket ID',
      type: 'short-input',
      placeholder: 'Enter the bucket ID to organize the task (optional)',
      condition: { field: 'operation', value: ['create_task', 'update_task'] },
    },

    {
      id: 'priority',
      title: 'Priority',
      type: 'short-input',
      placeholder: 'Enter priority (0-10, optional)',
      mode: 'advanced',
      condition: { field: 'operation', value: ['create_task', 'update_task'] },
    },

    {
      id: 'percentComplete',
      title: 'Percent Complete',
      type: 'short-input',
      placeholder: 'Enter completion percentage (0-100, optional)',
      mode: 'advanced',
      condition: { field: 'operation', value: ['create_task', 'update_task'] },
    },

    {
      id: 'addChecklistItems',
      title: 'Add Checklist Items',
      type: 'long-input',
      placeholder: 'One checklist item title per line',
      condition: { field: 'operation', value: ['update_task_details'] },
    },

    {
      id: 'checkChecklistItemIds',
      title: 'Check Checklist Item IDs',
      type: 'short-input',
      placeholder: 'Comma-separated checklist item IDs to mark checked',
      mode: 'advanced',
      condition: { field: 'operation', value: ['update_task_details'] },
    },

    {
      id: 'uncheckChecklistItemIds',
      title: 'Uncheck Checklist Item IDs',
      type: 'short-input',
      placeholder: 'Comma-separated checklist item IDs to mark unchecked',
      mode: 'advanced',
      condition: { field: 'operation', value: ['update_task_details'] },
    },

    {
      id: 'removeChecklistItemIds',
      title: 'Remove Checklist Item IDs',
      type: 'short-input',
      placeholder: 'Comma-separated checklist item IDs to remove',
      mode: 'advanced',
      condition: { field: 'operation', value: ['update_task_details'] },
    },

    {
      id: 'checklist',
      title: 'Checklist (JSON)',
      type: 'long-input',
      placeholder:
        'e.g. {"<generated-guid>": {"@odata.type": "microsoft.graph.plannerChecklistItem", "title": "Step 1", "isChecked": false}}',
      mode: 'advanced',
      condition: { field: 'operation', value: ['update_task_details'] },
    },

    {
      id: 'references',
      title: 'References (JSON)',
      type: 'long-input',
      placeholder:
        'e.g. {"https%3A//example%2Ecom": {"@odata.type": "microsoft.graph.plannerExternalReference", "alias": "Docs", "type": "Other"}}',
      mode: 'advanced',
      condition: { field: 'operation', value: ['update_task_details'] },
    },

    {
      id: 'previewType',
      title: 'Preview Type',
      type: 'short-input',
      placeholder: 'Enter preview type (automatic, noPreview, checklist, description, reference)',
      mode: 'advanced',
      condition: { field: 'operation', value: ['update_task_details'] },
    },

    {
      id: 'groupId',
      title: 'Microsoft 365 Group ID',
      type: 'short-input',
      placeholder: 'Enter the Microsoft 365 group ID that will own the plan',
      required: { field: 'operation', value: 'create_plan' },
      condition: { field: 'operation', value: ['create_plan'] },
      dependsOn: ['credential'],
    },

    {
      id: 'listPlansGroupId',
      title: 'Microsoft 365 Group ID',
      type: 'short-input',
      placeholder: "Enter a group ID to list its plans (optional, defaults to the user's plans)",
      condition: { field: 'operation', value: ['list_plans'] },
      dependsOn: ['credential'],
    },

    {
      id: 'planTitle',
      title: 'Plan Title',
      type: 'short-input',
      placeholder: 'Enter the plan title',
      required: { field: 'operation', value: ['create_plan', 'update_plan'] },
      condition: { field: 'operation', value: ['create_plan', 'update_plan'] },
      dependsOn: ['credential'],
    },

    // Applied categories for task create/update (color labels)
    {
      id: 'appliedCategories',
      title: 'Categories',
      type: 'short-input',
      placeholder: 'e.g. category1,category3,-category5',
      mode: 'advanced',
      condition: { field: 'operation', value: ['create_task', 'update_task'] },
      wandConfig: {
        enabled: true,
        prompt: `Generate a comma-separated list of Microsoft Planner category keys based on the user's description.
Valid keys are category1 through category25. Prefix a key with "-" to remove/clear that label (only meaningful on update).
Examples:
- "flag it blocked" -> category1
- "mark as urgent and needs review" -> category1,category2
- "remove the blocked label" -> -category1

Return ONLY the comma-separated category keys - no explanations, no extra text.`,
        placeholder:
          'Describe which category labels to apply or remove (e.g., "mark as blocked", "remove urgent label")...',
      },
    },

    // Category descriptions for plan details (color label names)
    {
      id: 'categoryDescriptions',
      title: 'Category Descriptions (JSON)',
      type: 'long-input',
      placeholder: 'e.g. {"category1": "Blocked", "category2": "At Risk"}',
      mode: 'advanced',
      condition: { field: 'operation', value: ['update_plan_details'] },
    },

    {
      id: 'sharedWith',
      title: 'Shared With (JSON)',
      type: 'long-input',
      placeholder: 'e.g. {"<user-id>": true}',
      mode: 'advanced',
      condition: { field: 'operation', value: ['update_plan_details'] },
    },
  ],
  tools: {
    access: [
      'microsoft_planner_read_task',
      'microsoft_planner_create_task',
      'microsoft_planner_update_task',
      'microsoft_planner_delete_task',
      'microsoft_planner_list_plans',
      'microsoft_planner_read_plan',
      'microsoft_planner_create_plan',
      'microsoft_planner_update_plan',
      'microsoft_planner_get_plan_details',
      'microsoft_planner_update_plan_details',
      'microsoft_planner_delete_plan',
      'microsoft_planner_list_buckets',
      'microsoft_planner_read_bucket',
      'microsoft_planner_create_bucket',
      'microsoft_planner_update_bucket',
      'microsoft_planner_delete_bucket',
      'microsoft_planner_get_task_details',
      'microsoft_planner_update_task_details',
    ],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'read_task':
            return 'microsoft_planner_read_task'
          case 'create_task':
            return 'microsoft_planner_create_task'
          case 'update_task':
            return 'microsoft_planner_update_task'
          case 'delete_task':
            return 'microsoft_planner_delete_task'
          case 'list_plans':
            return 'microsoft_planner_list_plans'
          case 'read_plan':
            return 'microsoft_planner_read_plan'
          case 'create_plan':
            return 'microsoft_planner_create_plan'
          case 'update_plan':
            return 'microsoft_planner_update_plan'
          case 'get_plan_details':
            return 'microsoft_planner_get_plan_details'
          case 'update_plan_details':
            return 'microsoft_planner_update_plan_details'
          case 'delete_plan':
            return 'microsoft_planner_delete_plan'
          case 'list_buckets':
            return 'microsoft_planner_list_buckets'
          case 'read_bucket':
            return 'microsoft_planner_read_bucket'
          case 'create_bucket':
            return 'microsoft_planner_create_bucket'
          case 'update_bucket':
            return 'microsoft_planner_update_bucket'
          case 'delete_bucket':
            return 'microsoft_planner_delete_bucket'
          case 'get_task_details':
            return 'microsoft_planner_get_task_details'
          case 'update_task_details':
            return 'microsoft_planner_update_task_details'
          default:
            throw new Error(`Invalid Microsoft Planner operation: ${params.operation}`)
        }
      },
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        const {
          oauthCredential,
          groupId,
          planId,
          readTaskId, // Canonical param from taskSelector (basic) or manualReadTaskId (advanced) for read_task
          updateTaskId,
          bucketId,
          bucketIdForRead,
          title,
          name,
          planTitle,
          description,
          dueDateTime,
          startDateTime,
          assigneeUserId,
          priority,
          percentComplete,
          etag,
          checklist,
          references,
          previewType,
          appliedCategories,
          categoryDescriptions,
          sharedWith,
          listPlansGroupId,
          readBucketId,
          removeAssigneeIds,
          addChecklistItems,
          checkChecklistItemIds,
          uncheckChecklistItemIds,
          removeChecklistItemIds,
          ...rest
        } = params

        const baseParams: MicrosoftPlannerBlockParams = {
          ...rest,
          oauthCredential,
        }

        const effectiveReadTaskId = readTaskId ? String(readTaskId).trim() : ''
        const effectiveUpdateTaskId =
          (updateTaskId ? String(updateTaskId).trim() : '') ||
          toolCallArg(context, rest.taskId) ||
          ''
        const effectiveBucketId = (bucketIdForRead || bucketId || '').trim()

        if (operation === 'list_plans') {
          const listGroupId = listPlansGroupId?.trim() || toolCallArg(context, groupId)?.trim()
          return listGroupId ? { ...baseParams, groupId: listGroupId } : baseParams
        }

        if (operation === 'read_plan') {
          return {
            ...baseParams,
            planId: planId?.trim(),
          }
        }

        if (operation === 'create_plan') {
          return {
            ...baseParams,
            groupId: groupId?.trim(),
            title: planTitle?.trim() || toolCallArg(context, title),
          }
        }

        if (operation === 'update_plan') {
          return {
            ...baseParams,
            planId: planId?.trim(),
            etag: etag?.trim(),
            title: planTitle?.trim() || toolCallArg(context, title),
          }
        }

        if (operation === 'get_plan_details') {
          return {
            ...baseParams,
            planId: planId?.trim(),
          }
        }

        if (operation === 'update_plan_details') {
          const updatePlanDetailsParams: MicrosoftPlannerBlockParams = {
            ...baseParams,
            planId: planId?.trim(),
            etag: etag?.trim(),
          }
          if (typeof categoryDescriptions === 'string' && categoryDescriptions.trim()) {
            updatePlanDetailsParams.categoryDescriptions = categoryDescriptions.trim()
          }
          if (typeof sharedWith === 'string' && sharedWith.trim()) {
            updatePlanDetailsParams.sharedWith = sharedWith.trim()
          }
          return updatePlanDetailsParams
        }

        if (operation === 'delete_plan') {
          return {
            ...baseParams,
            planId: planId?.trim(),
            etag: etag?.trim(),
          }
        }

        if (operation === 'list_buckets') {
          return {
            ...baseParams,
            planId: planId?.trim(),
          }
        }

        if (operation === 'read_bucket') {
          return {
            ...baseParams,
            bucketId: effectiveBucketId,
          }
        }

        if (operation === 'create_bucket') {
          return {
            ...baseParams,
            planId: planId?.trim(),
            name: name?.trim(),
          }
        }

        if (operation === 'update_bucket') {
          const updateBucketParams: MicrosoftPlannerBlockParams = {
            ...baseParams,
            bucketId: effectiveBucketId,
            etag: etag?.trim(),
          }
          if (name?.trim()) {
            updateBucketParams.name = name.trim()
          }
          return updateBucketParams
        }

        if (operation === 'delete_bucket') {
          return {
            ...baseParams,
            bucketId: effectiveBucketId,
            etag: etag?.trim(),
          }
        }

        if (operation === 'read_task') {
          const readParams: MicrosoftPlannerBlockParams = { ...baseParams }

          const readTaskBucketId = readBucketId?.trim() || toolCallArg(context, bucketId)?.trim()
          if (effectiveReadTaskId) {
            readParams.taskId = effectiveReadTaskId
          } else if (readTaskBucketId) {
            readParams.bucketId = readTaskBucketId
          } else if (planId?.trim()) {
            readParams.planId = planId.trim()
          }

          return readParams
        }

        if (operation === 'create_task') {
          const createParams: MicrosoftPlannerBlockParams = {
            ...baseParams,
            planId: planId?.trim(),
            title: title?.trim(),
          }

          if (dueDateTime?.trim()) {
            createParams.dueDateTime = dueDateTime.trim()
          }
          if (startDateTime?.trim()) {
            createParams.startDateTime = startDateTime.trim()
          }
          if (priority !== undefined && String(priority).trim() !== '') {
            createParams.priority = Number(priority)
          }
          if (percentComplete !== undefined && String(percentComplete).trim() !== '') {
            createParams.percentComplete = Number(percentComplete)
          }
          if (assigneeUserId?.trim()) {
            createParams.assigneeUserId = assigneeUserId.trim()
          }
          if (effectiveBucketId) {
            createParams.bucketId = effectiveBucketId
          }
          if (appliedCategories?.trim()) {
            createParams.appliedCategories = appliedCategories.trim()
          }

          return createParams
        }

        if (operation === 'update_task') {
          const updateParams: MicrosoftPlannerBlockParams = {
            ...baseParams,
            taskId: effectiveUpdateTaskId,
            etag: etag?.trim(),
          }

          if (title?.trim()) {
            updateParams.title = title.trim()
          }
          if (effectiveBucketId) {
            updateParams.bucketId = effectiveBucketId
          }
          if (dueDateTime?.trim()) {
            updateParams.dueDateTime = dueDateTime.trim()
          }
          if (startDateTime?.trim()) {
            updateParams.startDateTime = startDateTime.trim()
          }
          if (assigneeUserId?.trim()) {
            updateParams.assigneeUserId = assigneeUserId.trim()
          }
          if (priority !== undefined && String(priority).trim() !== '') {
            updateParams.priority = Number(priority)
          }
          if (percentComplete !== undefined && String(percentComplete).trim() !== '') {
            updateParams.percentComplete = Number(percentComplete)
          }
          if (appliedCategories?.trim()) {
            updateParams.appliedCategories = appliedCategories.trim()
          }
          const unassignUserIds = listFieldValue(removeAssigneeIds)
          if (unassignUserIds) {
            updateParams.removeAssigneeIds = unassignUserIds
          }

          return updateParams
        }

        if (operation === 'delete_task') {
          return {
            ...baseParams,
            taskId: effectiveUpdateTaskId,
            etag: etag?.trim(),
          }
        }

        if (operation === 'get_task_details') {
          return {
            ...baseParams,
            taskId: effectiveUpdateTaskId,
          }
        }

        if (operation === 'update_task_details') {
          const updateDetailsParams: MicrosoftPlannerBlockParams = {
            ...baseParams,
            taskId: effectiveUpdateTaskId,
            etag: etag?.trim(),
          }

          if (description?.trim()) {
            updateDetailsParams.description = description.trim()
          }
          if (typeof checklist === 'string' && checklist.trim()) {
            updateDetailsParams.checklist = checklist.trim()
          }
          if (typeof references === 'string' && references.trim()) {
            updateDetailsParams.references = references.trim()
          }
          if (previewType?.trim()) {
            updateDetailsParams.previewType = previewType.trim()
          }
          const checklistOperations = {
            addChecklistItems,
            checkChecklistItemIds,
            uncheckChecklistItemIds,
            removeChecklistItemIds,
          }
          for (const [key, value] of Object.entries(checklistOperations)) {
            const listValue = listFieldValue(value)
            if (listValue) {
              updateDetailsParams[key] = listValue
            }
          }

          return updateDetailsParams
        }

        return baseParams
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Microsoft account credential' },
    groupId: { type: 'string', description: 'Microsoft 365 group ID' },
    planId: { type: 'string', description: 'Plan ID' },
    readTaskId: { type: 'string', description: 'Task ID for read operation' },
    updateTaskId: { type: 'string', description: 'Task ID for update/delete operations' },
    bucketId: { type: 'string', description: 'Bucket ID' },
    bucketIdForRead: { type: 'string', description: 'Bucket ID for read operations' },
    title: { type: 'string', description: 'Task title' },
    name: { type: 'string', description: 'Bucket name' },
    planTitle: { type: 'string', description: 'Plan title for create/update plan' },
    description: { type: 'string', description: 'Task details description' },
    dueDateTime: { type: 'string', description: 'Due date' },
    startDateTime: { type: 'string', description: 'Start date' },
    assigneeUserId: { type: 'string', description: 'Assignee user ID' },
    priority: { type: 'number', description: 'Task priority (0-10)' },
    percentComplete: { type: 'number', description: 'Task completion percentage (0-100)' },
    etag: { type: 'string', description: 'ETag for update/delete operations' },
    checklist: { type: 'string', description: 'Checklist items as JSON' },
    references: { type: 'string', description: 'References as JSON' },
    previewType: { type: 'string', description: 'Preview type for task details' },
    appliedCategories: {
      type: 'string',
      description: 'Comma-separated category labels to apply to a task (e.g., category1,category3)',
    },
    categoryDescriptions: { type: 'string', description: 'Plan category label names as JSON' },
    sharedWith: { type: 'string', description: 'Plan shared-with user IDs as JSON' },
    listPlansGroupId: {
      type: 'string',
      description: 'Microsoft 365 group ID whose plans to list',
    },
    readBucketId: { type: 'string', description: 'Bucket ID to read tasks from' },
    removeAssigneeIds: {
      type: 'string',
      description: 'Comma-separated user IDs to unassign from a task',
    },
    addChecklistItems: {
      type: 'string',
      description: 'Checklist item titles to add, one per line',
    },
    checkChecklistItemIds: {
      type: 'string',
      description: 'Comma-separated checklist item IDs to mark checked',
    },
    uncheckChecklistItemIds: {
      type: 'string',
      description: 'Comma-separated checklist item IDs to mark unchecked',
    },
    removeChecklistItemIds: {
      type: 'string',
      description: 'Comma-separated checklist item IDs to remove',
    },
  },
  outputs: {
    message: {
      type: 'string',
      description: 'Success message from the operation',
    },
    task: {
      type: 'json',
      description:
        'The Microsoft Planner task object as returned by Graph (id, title, planId, bucketId, percentComplete, priority, startDateTime, dueDateTime, assignments keyed by user ID, appliedCategories, @odata.etag). The description and checklist live on task details.',
    },
    tasks: {
      type: 'json',
      description:
        'Array of Microsoft Planner tasks (id, title, planId, bucketId, percentComplete, priority, startDateTime, dueDateTime, createdDateTime, completedDateTime, hasDescription, assignments as user IDs, assignees with userId/assignedDateTime/assignedBy, appliedCategories, checklistItemCount, activeChecklistItemCount, referenceCount, previewType, orderHint, conversationThreadId, createdBy, completedBy, etag)',
    },
    taskId: {
      type: 'string',
      description: 'ID of the task',
    },
    etag: {
      type: 'string',
      description: 'ETag of the resource - use this for update/delete operations',
    },
    plan: {
      type: 'json',
      description: 'The Microsoft Planner plan object',
    },
    plans: {
      type: 'json',
      description: 'Array of Microsoft Planner plans',
    },
    planDetails: {
      type: 'json',
      description:
        'The Microsoft Planner plan details, including categoryDescriptions and sharedWith',
    },
    bucket: {
      type: 'json',
      description: 'The Microsoft Planner bucket object',
    },
    buckets: {
      type: 'json',
      description: 'Array of Microsoft Planner buckets',
    },
    taskDetails: {
      type: 'json',
      description:
        'The Microsoft Planner task details (id, description, previewType, checklist keyed by item ID with title/isChecked/orderHint, references keyed by encoded URL with alias/type, @odata.etag for Update Task Details)',
    },
    deleted: {
      type: 'boolean',
      description: 'Confirmation of deletion',
    },
    metadata: {
      type: 'json',
      description:
        'Additional metadata about the operation, such as timestamps, request status, or other relevant information.',
    },
  },
}

export const MicrosoftPlannerBlockMeta = {
  tags: ['project-management', 'microsoft-365'],
  url: 'https://www.microsoft.com/microsoft-365/business/task-management-software',
  templates: [
    {
      icon: MicrosoftPlannerIcon,
      title: 'Microsoft Planner sprint digest',
      prompt:
        'Create a scheduled weekly workflow that pulls Microsoft Planner bucket progress, computes completion rate per bucket, and posts a status digest to the project Microsoft Teams channel.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['team', 'reporting'],
      alsoIntegrations: ['microsoft_teams'],
    },
    {
      icon: MicrosoftPlannerIcon,
      title: 'Microsoft Planner SLA monitor',
      prompt:
        'Build a workflow that watches Microsoft Planner tasks with due dates, sends reminders 24 hours before, and escalates to managers in Teams when items breach SLA.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['team', 'monitoring'],
      alsoIntegrations: ['microsoft_teams'],
    },
    {
      icon: MicrosoftPlannerIcon,
      title: 'Microsoft Planner Excel-import',
      prompt:
        'Create a workflow that takes a Microsoft Excel task list, creates matching Planner tasks in the right bucket, and writes the planner IDs back to the spreadsheet for tracking.',
      modules: ['files', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['team', 'sync'],
      alsoIntegrations: ['microsoft_excel'],
    },
    {
      icon: MicrosoftPlannerIcon,
      title: 'Microsoft Planner blocker watcher',
      prompt:
        'Build a scheduled workflow that scans Microsoft Planner tasks tagged blocked, identifies the blocking party, and posts a Teams ping with the context to unblock the work.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['team', 'automation'],
      alsoIntegrations: ['microsoft_teams'],
    },
    {
      icon: MicrosoftPlannerIcon,
      title: 'Microsoft Planner template launcher',
      prompt:
        'Create a scheduled workflow that polls Microsoft Dataverse for new projects and creates a Planner plan from the project template, populates the standard buckets, and assigns the right owners.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['enterprise', 'automation'],
      alsoIntegrations: ['microsoft_dataverse'],
    },
    {
      icon: MicrosoftPlannerIcon,
      title: 'Microsoft Planner retrospective',
      prompt:
        'Build a scheduled workflow that runs at the end of a sprint, pulls completed Microsoft Planner tasks, summarizes wins and patterns, and writes the retro doc to a SharePoint page.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['team', 'reporting'],
      alsoIntegrations: ['sharepoint'],
    },
    {
      icon: MicrosoftPlannerIcon,
      title: 'Microsoft Planner workload balancer',
      prompt:
        'Create a scheduled weekly workflow that audits Microsoft Planner assignment load per team member, suggests rebalancing, and posts the recommendations to the manager in Teams.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['hr', 'analysis'],
      alsoIntegrations: ['microsoft_teams'],
    },
  ],
  skills: [
    {
      name: 'create-task-in-bucket',
      description:
        'Create a Microsoft Planner task in a specific plan and bucket with title, due date, and assignee.',
      content:
        '# Create Planner Task\n\nCreate a new task in a Microsoft Planner plan, placing it in the right bucket and setting a due date and owner.\n\n## Steps\n1. Use List Plans to find the target plan, then List Buckets for that plan to locate the bucket id.\n2. Run Create Task with the plan id, a clear title, and the bucket id so it lands in the right column.\n3. If a due date was described in natural language, convert it to ISO 8601 (YYYY-MM-DDTHH:MM:SSZ) before passing dueDateTime.\n4. Set assigneeUserId when an owner is known.\n\n## Output\nConfirm the created task id and report title, bucket, due date, and assignee. Surface the etag for any follow-up updates.',
    },
    {
      name: 'set-up-plan-buckets',
      description:
        'Create a set of stage or phase buckets in a Planner plan to organize tasks by workflow column.',
      content:
        '# Set Up Plan Buckets\n\nStructure a Microsoft Planner plan into the workflow columns a team needs, such as To Do, In Progress, Review, and Done, or project phases.\n\n## Steps\n1. Use List Plans to find the target plan, then List Buckets to see which buckets already exist and avoid duplicates.\n2. Run Create Bucket once per desired column, passing the plan id and a clear bucket name.\n3. Keep names short and ordered so the board reads left to right as work progresses.\n\n## Output\nList every bucket id and name that now exists in the plan, marking which were newly created. Suggest the next bucket only if a stage is clearly missing.',
    },
    {
      name: 'add-task-checklist',
      description:
        'Add a step-by-step checklist to a Planner task so each subtask can be tracked and checked off.',
      content:
        '# Add Task Checklist\n\nBreak a Microsoft Planner task into trackable subtasks using its checklist.\n\n## Steps\n1. Identify the target task id, using Read Task to confirm the title if needed.\n2. Use Get Task Details to read the current checklist and capture the etag required for updates.\n3. Run Update Task Details with the checklist items to add, passing the etag from the previous step.\n4. Set percentComplete on the task with Update Task when progress should reflect the checklist state.\n\n## Output\nConfirm the task id and list the checklist items now present. Note the refreshed etag for any further edits.',
    },
  ],
} as const satisfies BlockMeta
