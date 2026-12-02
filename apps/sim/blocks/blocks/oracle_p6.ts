import { OracleIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { parseOptionalJsonInput, parseOptionalNumberInput } from '@/blocks/utils'
import {
  ORACLE_P6_DEFAULT_LIMIT,
  ORACLE_P6_MAX_LIMIT,
  ORACLE_P6_MAX_SCHEDULE_WAIT_SECONDS,
  ORACLE_P6_OBJECT_TYPES,
} from '@/tools/oracle_p6/types'

const OBJECT_OPERATIONS = [
  'oracle_p6_query_objects',
  'oracle_p6_create_objects',
  'oracle_p6_update_objects',
  'oracle_p6_delete_object',
]
const READ_OPERATIONS = [
  'oracle_p6_list_projects',
  'oracle_p6_list_activities',
  'oracle_p6_query_objects',
]
const WRITE_OBJECTS_OPERATIONS = ['oracle_p6_create_objects', 'oracle_p6_update_objects']

export const OracleP6Block: BlockConfig = {
  type: 'oracle_p6',
  name: 'Oracle Primavera P6',
  description: 'Read and update P6 EPPM projects, activities, and schedules',
  longDescription:
    'Connect a Primavera P6 EPPM database through a saved P6 user. List projects and activities with their dates, progress, and float; read any P6 object type such as WBS, resources, assignments, relationships, codes, and UDFs; create, update, and delete objects; and run the scheduler on a project. P6 security for the connected user still applies.',
  docsLink: 'https://docs.sim.ai/integrations/oracle_p6',
  category: 'tools',
  integrationType: IntegrationType.Productivity,
  authMode: AuthMode.OAuth,
  bgColor: '#FFFFFF',
  icon: OracleIcon,
  canvasPresentation: {
    defaultTitle: 'Oracle Primavera P6',
    sentences: {
      byOperation: {
        oracle_p6_list_projects: ['List projects'],
        oracle_p6_list_activities: [
          { text: 'List activities in project', field: 'projectObjectId', core: true },
        ],
        oracle_p6_query_objects: [{ text: 'Read P6', field: 'objectType', core: true }],
        oracle_p6_create_objects: [{ text: 'Create P6', field: 'objectType', core: true }],
        oracle_p6_update_objects: [{ text: 'Update P6', field: 'objectType', core: true }],
        oracle_p6_delete_object: [
          { text: 'Delete P6', field: 'objectType', core: true },
          { text: '', field: 'objectId', core: true },
        ],
        oracle_p6_schedule_project: [
          { text: 'Schedule project', field: 'projectObjectId', core: true },
        ],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      value: () => 'oracle_p6_list_activities',
      options: [
        { label: 'List Projects', id: 'oracle_p6_list_projects' },
        { label: 'List Activities', id: 'oracle_p6_list_activities' },
        { label: 'Query Objects', id: 'oracle_p6_query_objects' },
        { label: 'Create Objects', id: 'oracle_p6_create_objects' },
        { label: 'Update Objects', id: 'oracle_p6_update_objects' },
        { label: 'Delete Object', id: 'oracle_p6_delete_object' },
        { label: 'Schedule Project', id: 'oracle_p6_schedule_project' },
      ],
    },
    {
      id: 'credential',
      title: 'Oracle P6 Account',
      type: 'oauth-input',
      serviceId: 'oracle-p6',
      credentialKind: 'service-account',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      placeholder: 'Select Oracle P6 credential',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Oracle P6 Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'objectType',
      title: 'Object Type',
      type: 'dropdown',
      value: () => 'activity',
      options: ORACLE_P6_OBJECT_TYPES.map((type) => ({ id: type.id, label: type.label })),
      condition: { field: 'operation', value: OBJECT_OPERATIONS },
      required: { field: 'operation', value: OBJECT_OPERATIONS },
    },
    {
      id: 'projectObjectId',
      title: 'Project ObjectId',
      type: 'short-input',
      placeholder: 'ObjectId from List Projects, e.g. 4521',
      condition: {
        field: 'operation',
        value: ['oracle_p6_list_activities', 'oracle_p6_schedule_project'],
      },
      required: { field: 'operation', value: 'oracle_p6_schedule_project' },
    },
    {
      id: 'fields',
      title: 'Fields',
      type: 'short-input',
      placeholder: 'ObjectId,Code,Name',
      condition: { field: 'operation', value: 'oracle_p6_query_objects' },
      required: { field: 'operation', value: 'oracle_p6_query_objects' },
    },
    {
      id: 'filter',
      title: 'Filter',
      type: 'short-input',
      placeholder: "Status :eq: 'In Progress'",
      condition: { field: 'operation', value: READ_OPERATIONS },
      wandConfig: {
        enabled: true,
        prompt:
          "Write a Primavera P6 EPPM REST filter expression. Use field names exactly as P6 spells them (e.g. Status, ProjectObjectId, LastUpdateDate), the operators :eq:, :gt:, :lt:, :gte:, :lte:, :like:, :and:, :or:, and IN(...), and single-quoted strings and dates, e.g. Status :eq: 'In Progress' :and: LastUpdateDate :gte: '2026-01-01'. Return ONLY the expression.",
        placeholder: 'Describe the rows you want',
      },
    },
    {
      id: 'orderBy',
      title: 'Order By',
      type: 'short-input',
      placeholder: 'Name asc',
      mode: 'advanced',
      condition: { field: 'operation', value: READ_OPERATIONS },
    },
    {
      id: 'limit',
      title: 'Limit',
      type: 'short-input',
      placeholder: `Defaults to ${ORACLE_P6_DEFAULT_LIMIT}, at most ${ORACLE_P6_MAX_LIMIT}`,
      mode: 'advanced',
      condition: { field: 'operation', value: READ_OPERATIONS },
    },
    {
      id: 'objects',
      title: 'Objects',
      type: 'code',
      language: 'json',
      placeholder: '[{"ObjectId":91022,"ActualStartDate":"2026-03-02T08:00:00"}]',
      condition: { field: 'operation', value: WRITE_OBJECTS_OPERATIONS },
      required: { field: 'operation', value: WRITE_OBJECTS_OPERATIONS },
      wandConfig: {
        enabled: true,
        generationType: 'json-array',
        prompt:
          'Generate a JSON array of Primavera P6 EPPM objects keyed by exact P6 field names (e.g. ObjectId, ProjectObjectId, WBSObjectId, Id, Name, ActualStartDate, ActualFinishDate, PhysicalPercentComplete). Updates must include each ObjectId. Use dates like 2026-03-02T08:00:00. Return ONLY the JSON array.',
        placeholder: 'Describe the objects to create or the changes to make',
      },
    },
    {
      id: 'objectId',
      title: 'ObjectId',
      type: 'short-input',
      placeholder: 'ObjectId of the object to delete',
      condition: { field: 'operation', value: 'oracle_p6_delete_object' },
      required: { field: 'operation', value: 'oracle_p6_delete_object' },
    },
    {
      id: 'dataDate',
      title: 'New Data Date',
      type: 'short-input',
      placeholder: 'Defaults to the current data date, e.g. 2026-03-02T08:00:00',
      mode: 'advanced',
      condition: { field: 'operation', value: 'oracle_p6_schedule_project' },
      wandConfig: {
        enabled: true,
        generationType: 'timestamp',
        prompt:
          'Generate a P6 data date as YYYY-MM-DDTHH:MM:SS with no time zone. Return ONLY the timestamp.',
        placeholder: 'Describe the data date',
      },
    },
    {
      id: 'waitSeconds',
      title: 'Wait (seconds)',
      type: 'short-input',
      placeholder: `0 to ${ORACLE_P6_MAX_SCHEDULE_WAIT_SECONDS}; defaults to 0, returning at once`,
      mode: 'advanced',
      condition: { field: 'operation', value: 'oracle_p6_schedule_project' },
    },
  ],
  tools: {
    access: [
      'oracle_p6_list_projects',
      'oracle_p6_list_activities',
      'oracle_p6_query_objects',
      'oracle_p6_create_objects',
      'oracle_p6_update_objects',
      'oracle_p6_delete_object',
      'oracle_p6_schedule_project',
    ],
    config: {
      tool: (params) => params.operation || 'oracle_p6_list_activities',
      params: (params) => ({
        projectObjectId: parseOptionalNumberInput(params.projectObjectId, 'Project ObjectId'),
        objectId: parseOptionalNumberInput(params.objectId, 'ObjectId'),
        limit: parseOptionalNumberInput(params.limit, 'Limit'),
        waitSeconds: parseOptionalNumberInput(params.waitSeconds, 'Wait (seconds)'),
        objects: parseOptionalJsonInput(params.objects, 'Objects'),
      }),
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Oracle P6 operation to perform' },
    oauthCredential: { type: 'string', description: 'Oracle P6 credential' },
    objectType: { type: 'string', description: 'P6 object type to read or change' },
    projectObjectId: { type: 'number', description: 'ObjectId of the project' },
    fields: { type: 'string', description: 'Comma-separated P6 field names to return' },
    filter: { type: 'string', description: 'P6 filter expression' },
    orderBy: { type: 'string', description: 'P6 sort order' },
    limit: { type: 'number', description: 'Most rows to return' },
    objects: { type: 'json', description: 'P6 objects to create or update' },
    objectId: { type: 'number', description: 'ObjectId of the object to delete' },
    dataDate: { type: 'string', description: 'New data date to schedule from' },
    waitSeconds: { type: 'number', description: 'Seconds to wait for the scheduling job' },
  },
  outputs: {
    projects: {
      type: 'json',
      description:
        '[{objectId, id, name, status, parentEpsObjectId, dataDate, plannedStartDate, startDate, finishDate, scheduledFinishDate, mustFinishByDate, lastUpdateDate}]',
      condition: { field: 'operation', value: 'oracle_p6_list_projects' },
    },
    activities: {
      type: 'json',
      description:
        '[{objectId, id, name, status, type, projectObjectId, projectId, wbsObjectId, wbsCode, startDate, finishDate, plannedStartDate, plannedFinishDate, actualStartDate, actualFinishDate, percentComplete, percentCompleteType, plannedDuration, remainingDuration, totalFloat, isCritical, lastUpdateDate}]',
      condition: { field: 'operation', value: 'oracle_p6_list_activities' },
    },
    objects: {
      type: 'json',
      description: '[{<requested P6 field>: value}], keyed by the P6 field names requested',
      condition: { field: 'operation', value: 'oracle_p6_query_objects' },
    },
    count: {
      type: 'number',
      description: 'Number of rows returned',
      condition: { field: 'operation', value: READ_OPERATIONS },
    },
    truncated: {
      type: 'boolean',
      description: 'Whether P6 matched more rows than the limit',
      condition: { field: 'operation', value: READ_OPERATIONS },
    },
    objectIds: {
      type: 'json',
      description: '[string] ObjectIds of the created objects, in request order',
      condition: { field: 'operation', value: 'oracle_p6_create_objects' },
    },
    updated: {
      type: 'boolean',
      description: 'Whether P6 reported the update as applied',
      condition: { field: 'operation', value: 'oracle_p6_update_objects' },
    },
    deleted: {
      type: 'boolean',
      description: 'Whether P6 reported the object as deleted',
      condition: { field: 'operation', value: 'oracle_p6_delete_object' },
    },
    jobId: {
      type: 'string',
      description: 'ID of the scheduling job',
      condition: { field: 'operation', value: 'oracle_p6_schedule_project' },
    },
    jobStatus: {
      type: 'string',
      description: 'Status P6 reported for the scheduling job',
      condition: { field: 'operation', value: 'oracle_p6_schedule_project' },
    },
  },
}

export const OracleP6BlockMeta = {
  tags: ['project-management', 'scheduling'],
  url: 'https://www.oracle.com/construction-engineering/primavera-p6/',
  skills: [
    {
      name: 'report-p6-schedule-health',
      description: 'Summarize where a P6 project stands from its activities.',
      content:
        '# Report P6 Schedule Health\n\n## Steps\n1. List projects and pick the requested one; note its data date.\n2. List its activities.\n3. Group them by status, and pick out critical activities and any with negative total float.\n4. Compare finish dates with planned finish dates to find slips.\n\n## Output\nState the data date, counts by status, and the critical, negative-float, and slipping activities with their IDs and dates. Say when the list was truncated.',
    },
    {
      name: 'record-p6-activity-progress',
      description: 'Apply reported field progress to P6 activities.',
      content:
        "# Record P6 Activity Progress\n\n## Steps\n1. List the project's activities and match each reported item to an activity ID.\n2. Confirm any ambiguous match before changing anything.\n3. Update the matched activities by ObjectId with ActualStartDate, ActualFinishDate, and the percent complete field their percent complete type uses.\n4. List the activities again to confirm the new values.\n\n## Output\nList each activity changed with its old and new values, and every reported item that matched no activity.",
    },
    {
      name: 'reschedule-p6-project',
      description: 'Run the P6 scheduler after a status update and report the result.',
      content:
        '# Reschedule a P6 Project\n\n## Steps\n1. Confirm progress for the period has been recorded.\n2. Schedule the project, passing the new data date when one is given, and wait for the job.\n3. List projects to read the new scheduled finish date, and list activities to find newly critical ones.\n\n## Output\nReport the job status, the old and new scheduled finish dates, and activities that became critical.',
    },
    {
      name: 'build-p6-look-ahead',
      description: 'List the activities due to start or finish in the next few weeks.',
      content:
        "# Build a P6 Look-Ahead\n\n## Steps\n1. List projects and read the selected project's data date.\n2. List its activities with a filter for start or finish dates between the data date and the end of the window, and status not Completed.\n3. Sort by start date and group by WBS code.\n\n## Output\nA table of activity ID, name, WBS, start, finish, status, and float for the window. Flag critical activities, and say when the list was truncated.",
    },
    {
      name: 'check-p6-schedule-logic',
      description: 'Flag common schedule-quality problems in a P6 project.',
      content:
        "# Check P6 Schedule Logic\n\n## Steps\n1. List the project's activities.\n2. Query relationships for the project with PredecessorActivityObjectId and SuccessorActivityObjectId.\n3. Find activities with no predecessor or no successor, negative total float, or very high total float.\n4. Find in-progress activities with no actual start, and completed ones with no actual finish.\n\n## Output\nList each problem with the affected activity IDs. These are checks in the spirit of common schedule assessments, not a formal DCMA score.",
    },
  ],
  templates: [
    {
      icon: OracleIcon,
      title: 'P6 weekly schedule digest',
      prompt:
        'Every Monday, list active P6 projects and their in-progress activities, and send a summary of critical and negative-float activities to the project controls channel.',
      modules: ['agent', 'scheduled', 'workflows'],
      category: 'operations',
      tags: ['project-management', 'scheduling'],
    },
    {
      icon: OracleIcon,
      title: 'P6 field progress capture',
      prompt:
        'When a superintendent reports progress, find the matching P6 activities and update their actual start, actual finish, and physical percent complete after confirming each change.',
      modules: ['agent', 'workflows'],
      category: 'operations',
      tags: ['project-management'],
    },
    {
      icon: OracleIcon,
      title: 'P6 slipping activity alert',
      prompt:
        'Daily, list activities whose finish date moved past their planned finish in each active P6 project and alert the activity owners with the slip in days.',
      modules: ['agent', 'scheduled', 'workflows'],
      category: 'operations',
      tags: ['project-management', 'scheduling'],
    },
    {
      icon: OracleIcon,
      title: 'P6 status update and reschedule',
      prompt:
        'After progress is recorded for the week, schedule the P6 project with the new data date and report the new project finish date and any activities that became critical.',
      modules: ['agent', 'workflows'],
      category: 'operations',
      tags: ['project-management', 'scheduling'],
    },
    {
      icon: OracleIcon,
      title: 'P6 resource loading check',
      prompt:
        'For a chosen P6 project, read its resource assignments and resources, and flag resources assigned to overlapping activities in the next four weeks.',
      modules: ['agent', 'workflows'],
      category: 'operations',
      tags: ['project-management'],
    },
    {
      icon: OracleIcon,
      title: 'P6 schedule to spreadsheet',
      prompt:
        'On request, export a P6 project’s activities with their WBS, dates, and progress into a table so the team can review the schedule outside P6.',
      modules: ['agent', 'tables', 'workflows'],
      category: 'operations',
      tags: ['project-management', 'spreadsheet'],
    },
    {
      icon: OracleIcon,
      title: 'P6 schedule question answering',
      prompt:
        'Answer questions about P6 projects such as what is late, what starts next week, or who owns an activity, by reading projects, activities, and WBS from P6.',
      modules: ['agent'],
      category: 'operations',
      tags: ['project-management'],
    },
  ],
} satisfies BlockMeta
