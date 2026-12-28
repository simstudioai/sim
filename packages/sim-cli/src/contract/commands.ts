import type { CliContract, ColumnSpec, CommandVariantSpec } from './types'

const ORGANIZATION_FLAG = {
  organizationId: { name: 'organization', describe: 'Organization identifier' },
} as const

const ACCESS_GRANT_FLAGS = {
  ...ORGANIZATION_FLAG,
  grantId: { name: 'grant', describe: 'Access grant identifier' },
} as const

const DEFAULT_FLAG = {
  isDefault: { name: 'default', boolean: true, negatable: true },
} as const

const ACCESS_REQUEST_COLUMNS: ColumnSpec[] = [
  { header: 'id' },
  { header: 'target', path: 'targetLabel' },
  { header: 'status' },
  { header: 'requester', path: 'requester.email' },
  { header: 'created', path: 'createdAt', format: 'timestamp' },
]

const WORKSPACE_FIELDS: ColumnSpec[] = [
  { header: 'id' },
  { header: 'name' },
  { header: 'color' },
  { header: 'logo', path: 'logoUrl' },
  { header: 'members', path: 'memberCount' },
  { header: 'created', path: 'createdAt', format: 'timestamp' },
  { header: 'updated', path: 'updatedAt', format: 'timestamp' },
]

const FILE_SHARE_FIELDS: ColumnSpec[] = [
  { header: 'shared', path: 'isActive', format: 'bool' },
  { header: 'URL', path: 'url' },
  { header: 'auth', path: 'authType' },
  { header: 'password set', path: 'hasPassword', format: 'bool' },
  { header: 'allowed emails', path: 'allowedEmails', format: 'count' },
]

const TABLE_NAME_HELP = 'Identifier: letters, numbers, and underscores; cannot start with a number'
const TABLE_FILTER_HELP =
  'Condition: {"field":"status","op":"eq","value":"active"}. Groups: {"all":[{"field":"status","op":"eq","value":"active"}]} or {"any":[{"field":"status","op":"eq","value":"active"}]}; group entries may also be nested groups. Operators: eq, ne, gt, gte, lt, lte, in, nin, contains, ncontains, startsWith, endsWith, like, ilike, nlike, nilike, isEmpty, isNotEmpty, isNull, isNotNull'
const TABLE_SORT_HELP =
  'Ordered sort keys: [{"field":"createdAt","direction":"desc"}] (direction: asc or desc)'
const KNOWLEDGE_TAG_DEFINITIONS_HELP =
  'Tag definitions: [{"tagSlot":"tag1","displayName":"category","fieldType":"text"}]'
const CUSTOM_TOOL_SCHEMA_HELP =
  'OpenAI function schema: {"type":"function","function":{"name":"...","parameters":{"type":"object","properties":{}}}}'
const DISPATCH_ROW_LIMIT_HELP =
  'Stop after this many eligible rows have run (1-1,000,000). Omit for an unbounded run'
const FILE_EDIT_HELP =
  'One edit object: {"mode":"search_replace","search":"old","content":"new","replaceAll":false}, {"mode":"replace_between","beforeAnchor":"start line","afterAnchor":"end line","content":"new"}, {"mode":"insert_after","anchor":"line","content":"new"}, or {"mode":"delete_between","startAnchor":"first line deleted","endAnchor":"ending line kept"}. Anchored modes also accept occurrence starting at 1'
/**
 * The shapes behind the graph-write batches.
 *
 * Both fields are `z.array(z.unknown())` on the wire, so the generated help
 * said only `<json|@file>` and the discriminant that decides what an entry even
 * means appeared nowhere in the terminal. One example per arm is what makes the
 * shape guessable, the same way `TABLE_FILTER_HELP` does for the predicate.
 */
const WORKFLOW_OPERATIONS_HELP =
  'Edits to apply, in a single batch, keyed by operation_type: [{"operation_type":"add","block_id":"my-fn","params":{"type":"function","name":"My Fn","inputs":{"code":"return {ok:true}"}}},{"operation_type":"edit","block_id":"<uuid>","params":{"name":"Renamed","connections":{"source":"my-fn"}}},{"operation_type":"delete","block_id":"<uuid>"}]. Also extract_from_subflow, whose params carry {"subflowId":"<loop-id>"}, and insert_into_subflow, which creates a block and so takes an add’s params plus that subflowId. To move an existing block into a loop or parallel (keeping its id), edit it with params {"parentId":"<loop-id>"}; {"parentId":null} moves it out'
/** How `--operations` wires and unwires edges, and what a rename rewrites. */
const WORKFLOW_OPERATIONS_GUIDE = `
Edges:
  connections maps a source handle to its targets: {"source":"<id>"}, {"source":["<a>","<b>"]},
  or {"source":{"block":"<id>","handle":"<target handle>"}}; "success" is an alias of "source".
  An add's connections create the new block's edges. An edit's connections REPLACE every
  outgoing edge of that block, on every handle: list again each edge to keep; {} removes them all.
  Moving a block into or out of a loop or parallel (parentId) removes each of its existing edges
  that would cross the container's boundary, atomic or not, and names them in warnings. Edges the
  batch itself asks for across a boundary are refused. Wire into the body from loop-start-source
  and onward from loop-end-source (parallel-start-source, parallel-end-source).
  To remove one edge, edit its source block with
  {"removeEdges":[{"targetBlockId":"<id>","sourceHandle":"source"}]} (sourceHandle defaults to
  "source").
Source handles:
  source               the normal path
  error                a failure (a block that has an error output)
  if, else-if-0, else  a condition's branches, in order (else-if-1, … for more)
  route-0, route-1, …  a router's routes, in order
  loop-start-source    a loop into its body; loop-end-source after the loop
  parallel-start-source, parallel-end-source  the same for a parallel
Renames:
  An edit's {"name":"New name"} also rewrites every <old key.field> reference to the block, in
  other blocks' inputs and in a loop's or parallel's collection and condition. Edits run after the
  batch's adds, so a block added in the same batch is rewritten too.
Inputs:
  inputs takes the field ids \`sim blocks get <type>\` lists (inputSchema, operationInputSchema),
  or the name a pair of them shares (inputDefinitions: tableId for tableSelector and
  manualTableId; a string goes to the typed field). Add the type it answers with: \`blocks get
  table\` answers table_v2, and an add of legacy table is refused. An edit's inputs replace each
  field they name whole (a responseFormat schema too) and keep the fields they do not name.
  conditions (condition): [{"title":"if","value":"<start.n> > 3"},{"title":"else if","value":"…"},
  {"title":"else","value":""}]; the last entry is the else. Each entry's id comes from its
  position (<block id>-if, <block id>-else-if-0, …, <block id>-else): an id you pass is replaced.
  inputFormat (Start): [{"name":"email","type":"string"}]; types string, number, boolean,
  object, array, file[]; an optional default "value" as text.
Block settings, beside inputs in an add's or edit's params:
  "retry":{"enabled":true,"maxTries":3,"waitBetweenTriesMs":1000} retries a failed block; null
  clears it. An api block's retries input repeats the request after a timeout, reset, 429 or
  5xx, not when the host does not resolve or refuses the connection; "retry" covers that. They
  nest: every try of "retry" runs the request with its retries.
Outputs:
  A block that fails outputs {"error":"<message>"}: connect its error handle and read
  <name.error> there (without one, the run fails). A Function's error leads with the line and
  code that threw; its <name.errorMessage> is the thrown message alone, the one to reply with.
  A Workflow block's result is the child's
  output; a child ending in a Response block gives {data, status, headers}, so read
  <call.result.data.x>. A Table block's row holds its cells under data: read a cell as
  <name.row.data.column> (<name.rows[0].data.column>).
References:
  Inside a loop or parallel body read <loop.currentItem> and <loop.index>, or
  <parallel.currentItem> and <parallel.index>; after it, <name.results>. A reference to a block
  that did not run (a branch not taken) is null as a whole value, in a condition or in a
  Function's code, and '' inside text.
Order:
  Operations run in phases whatever their order in the batch: deletes first, then
  extract_from_subflow, adds, insert_into_subflow and edits; operations of one type keep the
  order given, except insert_into_subflow, which runs a parent before its children. A delete plus an add with the same name therefore replaces the block in one batch.
Run logs:
  \`sim logs list --workflow <workflowId>\` lists a workflow's runs; \`sim logs get <runId> --trace
  --no-include-workflow-state\` shows each block's resolved inputs, outputs and errors.`
/** How to read `sim blocks get` for a `workflows operations apply` edit. */
const BLOCK_DETAIL_GUIDE = `
Reading it for \`sim workflows operations apply\`:
  id                    the type to add: \`blocks get table\` answers table_v2 (an add of legacy
                        table is refused); \`note\` says so when it is not the type asked for
  inputSchema           the field ids inputs takes; operationInputSchema, an operation's own
  inputDefinitions      the block's inputs by name; one a pair of fields shares (tableId for
                        tableSelector and manualTableId) is accepted in place of the pair
  outputs               what it outputs on success; a failed block outputs {"error":"…"}
                        instead, read on its error path as <name.error> (a Function also
                        outputs <name.errorMessage>, the thrown message without line or code)
Block settings such as retry are not fields: \`sim workflows operations apply --help\`.`
const WORKFLOW_SET_BLOCK_ENABLED_HELP =
  'Blocks to enable or disable, applied after --operations: [{"block_id":"<uuid>","enabled":false}]. Disabling a loop or parallel cascades to its unlocked descendants; enabling a block whose container is disabled is declined'
const WORKFLOW_VARIABLE_OPERATIONS_HELP =
  'Variable changes to apply in order, keyed by operation: [{"operation":"add","name":"my_var","type":"string","value":"hello"},{"operation":"edit","name":"my_var","value":"updated"},{"operation":"delete","name":"my_var"}]'
const MCP_PARAMETER_DESCRIPTIONS_HELP =
  'Per-field description overrides applied to the schema generated from the deployed workflow inputs, as [{"name":"email","description":"Customer email address"}]. A name matching no input field is ignored'
/**
 * Every folder-path input the API accepts.
 *
 * `folderPath` is what marks the field for per-segment encoding, so a folder is
 * typed by the name the app shows it under. It belongs on the shared constant
 * rather than on each of the thirty-odd fields, because one that was missed
 * would silently be the only place `/Folder 1` is still rejected.
 */
const FOLDER_PATH_INPUT = {
  describe: 'Folder path as shown in the app; the leading / is optional',
  folderPath: true,
} as const
const FOLDER_PATH_FLAG = {
  ...FOLDER_PATH_INPUT,
  name: 'folder',
} as const
const FOLDER_DELETE_FLAGS = {
  path: FOLDER_PATH_INPUT,
  recursive: { boolean: true, describe: 'Archive the folder and its descendants' },
} as const
const KNOWLEDGE_BASE_PATH_ARGUMENT = { knowledgeBaseId: 'knowledgeBaseId' } as const
/**
 * The signed control token a transfer route accepts, kept off the terminal.
 *
 * It is minted inside a handshake the CLI drives end to end and is never
 * printed, so there is no supported way for a caller to be holding one — a flag
 * for it can only fail, and where it is required the command it gates is
 * unreachable by construction. The token path exists for a raw-API caller
 * mid-upload; the CLI reaches the same resources through the API key and
 * workspace it already sends.
 */
const TRANSFER_TOKEN_OMITTED = { 'upload-token': { omit: true } } as const
/**
 * A `workflowId` request field, spelled `--workflow` like every other flag naming a workflow.
 * Commands that derived `--workflow-id` from the field name shipped that spelling, so it still
 * works, with the rename warning.
 */
const WORKFLOW_FLAG = { name: 'workflow', renamedFrom: ['workflow-id'] } as const
const WORKFLOW_RUN_SCOPE = {
  workflowId: {
    name: 'workflow',
    placeholder: 'workflowId',
    describe: 'Workflow ID',
  },
} as const
const FOLDER_PATHS_FLAG = { ...FOLDER_PATH_FLAG, list: true } as const
const TARGET_FOLDER_PATH_FLAG = {
  ...FOLDER_PATH_INPUT,
  name: 'to',
  describe: 'Destination folder path; omit for root',
} as const
/**
 * The comma-split list filters every log read shares.
 *
 * `listLogs`, `getLogStats` and `queryLogs` accept the same `z.string()` fields
 * that the route splits on commas. They live on one constant because a flag
 * that means `--workflow` on one log command and `--workflow-ids` on the next
 * is the exact divergence `spells one concept with one flag name` exists to
 * catch, and nothing about that failure would point back here.
 */
const LOG_LIST_FILTER_FLAGS = {
  workflowIds: { name: 'workflow', list: true, hiddenAliases: ['workflow-ids', 'workflow-id'] },
  folderPaths: FOLDER_PATHS_FLAG,
  triggers: { name: 'trigger', list: true },
} as const
const FOLDER_COLUMN: ColumnSpec = { header: 'folder', path: 'folderPath', format: 'folder-path' }
const FOLDER_LIST_COLUMNS: ColumnSpec[] = [
  { header: 'path', format: 'folder-path' },
  { header: 'name' },
  { header: 'parent', path: 'parentPath', format: 'folder-path' },
  { header: 'updated', path: 'updatedAt', format: 'timestamp' },
]
const FILE_VERSION_COLUMNS: ColumnSpec[] = [
  { header: 'version' },
  { header: 'current', path: 'isCurrent', format: 'bool' },
  { header: 'source' },
  { header: 'size', format: 'bytes' },
  { header: 'authors', format: 'people' },
  { header: 'created', path: 'createdAt', format: 'timestamp' },
  { header: 'superseded', path: 'supersededAt', format: 'timestamp' },
]
const FILE_VERSION_FIELDS: ColumnSpec[] = [
  { header: 'file', path: 'fileId' },
  { header: 'version' },
  { header: 'current', path: 'isCurrent', format: 'bool' },
  { header: 'source' },
  { header: 'restored from', path: 'restoredFromVersion' },
  { header: 'size', format: 'bytes' },
  { header: 'type', path: 'contentType' },
  { header: 'authors', format: 'people' },
  { header: 'created', path: 'createdAt', format: 'timestamp' },
  { header: 'updated', path: 'updatedAt', format: 'timestamp' },
  { header: 'superseded', path: 'supersededAt', format: 'timestamp' },
]
const FILE_REVERT_FIELDS: ColumnSpec[] = [
  { header: 'reverted', format: 'bool' },
  { header: 'file', path: 'file.id' },
  { header: 'name', path: 'file.name' },
  { header: 'version', path: 'version.version' },
  { header: 'source', path: 'version.source' },
  { header: 'restored from', path: 'version.restoredFromVersion' },
  { header: 'size', path: 'version.size', format: 'bytes' },
  { header: 'authors', path: 'version.authors', format: 'people' },
  { header: 'created', path: 'version.createdAt', format: 'timestamp' },
]

function moveResource(command: string, resource: string): CommandVariantSpec {
  return {
    command,
    positionals: ['folderPath'],
    requestFields: ['folderPath'],
    describe: `Move a ${resource} to a folder`,
  }
}

/**
 * The CLI contract for the v2 surface.
 *
 * Read this as a diff against what is already derivable — an operation absent
 * from this table still gets a command, built entirely from the generated
 * operation table. Only the entries below needed a human.
 *
 * Derived by default:
 *   listTables            → sim tables list
 *   getKnowledgeDocument  → sim knowledge documents get <knowledgeBaseId> <documentId>
 *   upsertTableRow        → sim tables upsert <tableId>
 */
export const CLI_CONTRACT: CliContract = {
  // Hidden in favour of the protocol `sim chat` command, which consumes the
  // endpoint as an NDJSON stream so the reply prints as it generates.
  chat: { hidden: true },
  askOrganizationAssistant: { hidden: true },
  createCredentialConnection: { hidden: true },
  createCredentialWorkloadIdentitySubject: { hidden: true },
  createServiceAccountCredential: { hidden: true },
  getBillingStatus: {
    command: 'billing status',
    allWorkspaces: true,
    // The credit and storage figures are the payer's, and the API returns null
    // for both to a workspace API key. Said here because the three credit
    // fields otherwise render as an unexplained em-dash for exactly the key
    // most people run the CLI with.
    describe:
      'Show billing status, credits spent, and storage used (credits and storage require an OAuth login or personal API key)',
    fields: [
      { header: 'plan' },
      { header: 'status' },
      { header: 'workspace', path: 'workspaceId' },
      { header: 'period start', path: 'period.start', format: 'timestamp' },
      { header: 'period end', path: 'period.end', format: 'timestamp' },
      { header: 'used credits', path: 'credits.used' },
      { header: 'limit credits', path: 'credits.limit' },
      { header: 'remaining credits', path: 'credits.remaining' },
      // `fields` is what drives table and text output, so the storage quota the
      // API returns beside the credits was visible only in JSON or YAML.
      { header: 'used storage', path: 'storage.usedBytes', format: 'bytes' },
      { header: 'limit storage', path: 'storage.limitBytes', format: 'bytes' },
      { header: 'storage used %', path: 'storage.percentUsed' },
    ],
  },
  listBillingLogs: {
    command: 'billing logs',
    allWorkspaces: true,
    // Which ledger answered depends on the credential, and the counts otherwise read
    // as a bug next to `billing status`. Said in the describe for the reason
    // `billing status` says its own caveat. The trailing parenthetical is what
    // keeps the generated docs heading unchanged.
    describe:
      "List credit usage events (an OAuth login or personal API key reports only your events; a workspace API key reports every member's in aggregate, unattributed)",
    flags: {
      source: {
        describe:
          'Filter by usage source; sim-chat combines Sim agent and workspace Chat usage, and mcp_copilot is Sim Chat used through MCP',
      },
      period: { describe: 'Billing period' },
      startDate: { describe: 'Custom period start (ISO 8601)' },
      endDate: { describe: 'Custom period end (ISO 8601)' },
    },
    // Which ledger answered: a user credential reports only the calling user's
    // events, a workspace key the whole workspace. The difference was silent —
    // same workspace, same window, same flags, a strictly smaller result.
    pageNote: { field: 'scope', label: 'scope' },
    columns: [
      { header: 'at', path: 'createdAt', format: 'timestamp' },
      { header: 'workspace', path: 'workspaceId' },
      { header: 'source' },
      { header: 'workflow', path: 'workflow.name' },
      { header: 'credits', path: 'creditCost' },
      { header: 'run', path: 'runId' },
      { header: 'id' },
    ],
  },

  // Name collisions: REST overloads one path for single and bulk
  // The derived name is identical for both, so the bulk form is renamed. AWS's
  // `batch-` prefix rather than a `--all` flag: the plural is a different and
  // more dangerous operation, and it should be a different word.
  deleteTableRows: {
    command: 'tables rows batch-delete',
    describe: 'Delete rows matching a filter, or an explicit list of ids',
    flags: {
      rowIds: { name: 'row', list: true, hiddenAliases: ['row-ids'] },
      filter: { json: true, describe: TABLE_FILTER_HELP },
    },
    confirm: 'This deletes every matching row and cannot be undone.',
    confirmListed: {
      field: 'rowIds',
      text: (count) =>
        `This deletes ${count === null ? 'the listed rows' : count === 1 ? 'this row' : `these ${count} rows`} and cannot be undone.`,
    },
  },
  updateRowsByFilter: {
    command: 'tables rows batch-update',
    describe: 'Update every row matching a filter',
    flags: {
      filter: { json: true, describe: TABLE_FILTER_HELP },
      data: { json: true },
    },
    confirm: 'This updates every matching row and cannot be undone.',
  },
  // Same overload one level down: PATCH `/documents` is the bulk form of PATCH
  // `/documents/[documentId]`. Both derived to `knowledge documents update`, and
  // because commander resolves a duplicate name to the first registered match,
  // the bulk form silently shadowed the single-document one — its flags were
  // unreachable from the terminal.
  bulkUpdateKnowledgeDocuments: {
    command: 'knowledge documents batch-update',
    describe: 'Enable or disable every matching document',
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
    flags: {
      documentIds: { name: 'document', list: true },
      selectAll: { boolean: true, describe: 'Apply to every document in the knowledge base' },
    },
  },
  // Same overload again for chunks: PATCH `/chunks` is the bulk form of PATCH
  // `/chunks/[chunkId]`.
  bulkUpdateKnowledgeChunks: {
    command: 'knowledge chunks batch-update',
    describe: 'Enable, disable, or delete many chunks at once',
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
    flags: {
      chunkIds: { name: 'chunk', list: true },
    },
    // `--operation delete` reaches the same destructive path as `knowledge
    // chunks delete`, which is confirm-gated, so the bulk form is gated too.
    // The document batch-update above is not: it only enables or disables.
    //
    // `confirm` is one message for the whole command, and the operation is a
    // flag value, so the gate cannot branch on it here. The message therefore
    // has to be true of an `enable` as well — both are reversible and neither
    // destroys anything. Claiming a possible irreversible delete on every
    // invocation is what teaches the reflexive `--yes` the gate depends on
    // nobody learning.
    confirm:
      'This applies --operation to every named chunk; with --operation delete it deletes them and their embeddings, which cannot be undone.',
  },
  createKnowledgeConnector: {
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
  },
  listKnowledgeConnectors: {
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
  },
  getKnowledgeConnector: {
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
  },
  listKnowledgeConnectorDocuments: {
    command: 'knowledge connectors documents list',
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
  },
  updateKnowledgeConnector: {
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
  },
  updateKnowledgeConnectorDocuments: {
    command: 'knowledge connectors documents update',
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
    flags: {
      documentIds: { name: 'document', list: true },
    },
  },
  restoreKnowledgeConnector: {
    command: 'knowledge connectors restore',
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
    describe:
      'Restore a disconnected knowledge connector before its document retention window expires',
  },
  syncKnowledgeConnector: {
    command: 'knowledge connectors sync',
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
    describe: 'Queue a knowledge connector synchronization',
  },
  // `DELETE /workflows/[id]/deploy` is an undeploy, not a delete.
  undeployWorkflow: {
    command: 'workflows undeploy',
    describe: 'Take a workflow out of deployment',
    // Nothing about the name says "delete", so the destructive sweep never
    // reached it — yet every consumer of the workflow breaks the moment it
    // runs, the published MCP tools included.
    //
    // The outage is the whole of it: a workflow's MCP registrations are
    // archived rather than deleted, and deploying again republishes it on
    // exactly the servers it was on before. So the message says "until it is
    // deployed again" and claims no permanent loss — a warning that overstates
    // is the same defect as one that is silent, and this gate only works while
    // callers believe it.
    confirm:
      'This takes the workflow offline for every API and chat consumer, and agents calling its MCP tools lose access until it is deployed again.',
  },
  // `GET /workflows/[id]/deployment` is a collection-shaped path holding one
  // record, so the derived `list` promised a page of deployments there is no
  // such thing as. `status` is what the singular group beside `versions` can be
  // asked for.
  getWorkflowDeployment: {
    command: 'workflows deployment status',
    renamedFrom: ['workflows deployment list'],
    describe: 'Show a workflow’s current deployment',
  },
  listWorkflowTriggers: {
    describe: 'Show the health of every trigger the live deployment serves',
    columns: [
      { header: 'block', path: 'blockId' },
      { header: 'kind' },
      { header: 'provider' },
      { header: 'status' },
      { header: 'failures', path: 'failedCount' },
      { header: 'last failed', path: 'lastFailedAt', format: 'timestamp' },
      { header: 'next run', path: 'nextRunAt', format: 'timestamp' },
    ],
  },
  updateWorkflowTrigger: {
    describe: 'Enable or disable one trigger of the live deployment',
  },
  listWorkspaceSchedules: {
    describe: 'Show the timing and health of every schedule the workspace’s deployments run',
    columns: [
      { header: 'workflow', path: 'workflowName' },
      { header: 'block', path: 'blockId' },
      { header: 'cron', path: 'cronExpression' },
      { header: 'timezone' },
      { header: 'status' },
      { header: 'failures', path: 'failedCount' },
      { header: 'next run', path: 'nextRunAt', format: 'timestamp' },
    ],
  },
  setSecret: { hidden: true },

  // Soft deletes, all three: `tables restore`, `knowledge restore` and
  // `workflows restore` bring the resource back with its contents intact. The
  // messages promised an irreversible loss, which is the one thing a confirm
  // gate must get right — `deleteFile` already says "archives".
  deleteTable: {
    confirm: 'This archives the table and all of its rows; restore with `tables restore`.',
  },
  deleteTableRow: { confirm: 'This deletes the row.' },
  deleteTableColumn: {
    confirm: 'This deletes the column and its values in every row.',
    fields: [{ header: 'remaining columns', path: 'columns', format: 'count' }],
  },
  deleteKnowledgeBase: {
    confirm:
      'This archives the knowledge base and every document in it; restore with `knowledge restore`.',
  },
  deleteKnowledgeDocument: {
    describe: 'Delete a document from a knowledge base',
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
    confirm: 'This deletes the document and its embeddings.',
  },
  deleteKnowledgeConnector: {
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
    confirm:
      'This deletes the connector; --delete-documents also deletes its synchronized documents.',
  },
  deleteFile: { confirm: 'This archives the file.' },
  deleteCredential: {
    confirm: 'This disconnects the credential and removes its stored authentication.',
  },
  listCredentialMembers: {
    columns: [
      { header: 'user', path: 'userId' },
      { header: 'name', path: 'userName' },
      { header: 'email', path: 'userEmail' },
      { header: 'role' },
      { header: 'status' },
      { header: 'source', path: 'roleSource' },
    ],
  },
  upsertCredentialMember: {
    command: 'credentials members upsert',
    flags: { userId: { name: 'user' } },
  },
  removeCredentialMember: {
    command: 'credentials members remove',
    confirm: 'This revokes the selected user’s explicit credential grant.',
  },
  deleteSkill: { confirm: 'This deletes the skill.' },
  revokeSkillEditor: {
    confirm: 'This revokes the explicit skill editor grant for the selected email.',
  },
  deleteCustomTool: { confirm: 'This deletes the custom tool.' },
  deleteSandbox: {
    confirm: 'This deletes the sandbox; Function blocks that select it fail until re-pointed.',
  },
  deleteMcpServer: {
    confirm: 'This removes the MCP server and the tools it provides.',
  },
  deleteSecret: {
    confirm: 'This deletes the secret; anything using it may stop working.',
  },
  deleteWorkflow: {
    confirm: 'This archives the workflow and its run history; restore with `workflows restore`.',
  },
  deleteTableView: { confirm: 'This deletes the saved view and its filters.' },
  deleteWorkflowGroup: {
    // Not just the grouping: the group's output columns go with it, row data
    // included. The workflow it dispatched to is a separate resource and stays.
    confirm:
      'This deletes the group AND its output columns with all of their row data; the workflow it pointed at is untouched.',
    fields: [
      { header: 'id' },
      { header: 'deleted', format: 'bool' },
      { header: 'remaining columns', path: 'columns', format: 'count' },
    ],
  },
  updateWorkflowGroup: {
    flags: { workflowId: WORKFLOW_FLAG },
  },
  // Fields whose type misdescribes their meaning
  // `z.string()` that the route splits on commas. No generator can infer this.
  listLogs: {
    describe: 'List run logs, such as failed or errored runs, by workflow, trigger or time',
    flags: {
      ...LOG_LIST_FILTER_FLAGS,
      // The `workflow` column below reads `workflow.name`, which the API only
      // sends at `full` — at its own `basic` default every row's workflow was an
      // em-dash and a run had nothing naming what ran. Asked for by default so
      // the declared columns can be filled; an explicit `--details basic` wins.
      details: {
        requestDefault: 'full',
        describe: 'Response detail level; full is requested by default to name each run’s workflow',
      },
      includeTraceSpans: {
        boolean: true,
        describe: 'Include trace spans in JSON or YAML output (implies full detail)',
      },
      includeFinalOutput: {
        boolean: true,
        describe: 'Include final output in JSON or YAML output (implies full detail)',
      },
    },
    // The floors are for `logs follow`, which locks its widths on the first
    // batch and had nothing to measure at `-n 0`. Each is what the column's own
    // rendering needs beyond its header label: an ISO timestamp trimmed to
    // seconds, the longest status and core trigger type, a UUID run id, and a
    // four-decimal cost above ten credits. `workflow` is free text with no
    // bound, so its floor is editorial — enough to tell two runs apart.
    // `duration` carries none: a lock is never narrower than its own header,
    // and `DURATION` is already the eight characters a floor would have asked
    // for.
    columns: [
      { header: 'started', path: 'startedAt', format: 'timestamp', minWidth: 19 },
      { header: 'status', minWidth: 9 },
      { header: 'level' },
      { header: 'trigger', minWidth: 12 },
      { header: 'workflow', path: 'workflow.name', minWidth: 24 },
      { header: 'duration', path: 'totalDurationMs', format: 'duration' },
      { header: 'cost', path: 'cost.total', format: 'cost', minWidth: 8 },
      { header: 'run', path: 'runId', minWidth: 36 },
    ],
  },
  getLog: {
    describe: 'Show run diagnostics',
    expandedTrace: true,
    flags: {
      // The snapshot repeats the block configuration `workflows get` already
      // serves, and is the bulk of a log after its trace. An agent diagnosing a
      // run reads the trace, so the agent's invocations leave it out unless asked.
      includeWorkflowState: {
        embeddedRequestDefault: 'false',
        describe:
          'Include the saved workflow snapshot (default: true, or false when the Sim agent runs the command). Set false to omit block configuration from a log read. Other run fields are unchanged.',
      },
    },
    fields: [
      { header: 'run', path: 'runId' },
      { header: 'workflow', path: 'workflow.name' },
      { header: 'status' },
      { header: 'level' },
      { header: 'trigger' },
      { header: 'started', path: 'startedAt', format: 'timestamp' },
      { header: 'ended', path: 'endedAt', format: 'timestamp' },
      { header: 'duration', path: 'totalDurationMs', format: 'duration' },
      { header: 'cost', path: 'cost.total', format: 'cost' },
      { header: 'files', format: 'count' },
      { header: 'trace', path: 'traceSpans', format: 'trace-count' },
    ],
  },
  /**
   * Single-record GETs. `deriveCommandPath` calls a `GET` a `list` unless the
   * path ends in a parameter, so each of these derived to `... list` while
   * returning exactly one thing — the defect already corrected above for
   * `getWorkflowDeployment`. None of these spellings has shipped, so no
   * `renamedFrom` is owed.
   */
  getMeta: {
    command: 'meta status',
    describe: 'Show API availability and the calling credential’s type and expiry',
  },
  listChatDeployments: {
    flags: { workflowId: WORKFLOW_FLAG },
  },
  getWorkflowChatDeployment: {
    command: 'workflows chat status',
    describe: 'Show a workflow’s chat deployment',
  },
  getLogStats: {
    command: 'logs stats',
    describe: 'Summarize run counts, failures and latency over a window',
    flags: LOG_LIST_FILTER_FLAGS,
    // Undeclared, the summary fell through to the generic key dump: the whole
    // `workflows` series printed as one truncated line of raw JSON, the window
    // as another, and `avgLatency` as a raw float — the one duration in the
    // response the `Ms` suffix does not rescue.
    fields: [
      { header: 'runs', path: 'totalRuns' },
      { header: 'errors', path: 'totalErrors' },
      { header: 'avg latency', path: 'avgLatency', format: 'duration' },
      { header: 'window start', path: 'timeBounds.start', format: 'timestamp' },
      { header: 'window end', path: 'timeBounds.end', format: 'timestamp' },
      { header: 'bucket width', path: 'segmentMs', format: 'duration' },
      { header: 'workflows', format: 'count' },
      { header: 'workflows truncated', path: 'workflowsTruncated', format: 'bool' },
    ],
  },
  readFileText: {
    command: 'files read',
    describe: 'Read a file’s text content as JSON or YAML',
    document: true,
  },
  // Publishing a workflow for an outside agent to call, and withdrawing it.
  createWorkflowMcpServer: {
    flags: { workflowIds: { name: 'workflow', list: true } },
  },
  deleteWorkflowMcpServer: {
    confirm: 'This deletes the MCP server, and any agent calling its tools loses access.',
  },
  deployWorkflowMcpTool: {
    flags: {
      workflowId: WORKFLOW_FLAG,
      parameterDescriptions: { json: true, describe: MCP_PARAMETER_DESCRIPTIONS_HELP },
    },
  },
  // The same miss the comment on `listMcpServers` describes, one family over:
  // undeclared, these dumped every scalar — both timestamps and, on the tools
  // list, `mcpServerUrl` and `apiEndpoint` truncated side by side — while
  // `toolCount`, the field you scan a server list for, came last.
  listWorkflowMcpServers: {
    columns: [
      { header: 'id' },
      { header: 'name' },
      { header: 'tools', path: 'toolCount' },
      { header: 'public', path: 'isPublic', format: 'bool' },
      { header: 'url', path: 'mcpServerUrl' },
      { header: 'updated', path: 'updatedAt', format: 'timestamp' },
    ],
  },
  listWorkflowMcpTools: {
    // `workflowId`, not the tool's own id: it is what `tools delete` addresses
    // the tool by.
    columns: [
      { header: 'tool', path: 'toolName' },
      { header: 'workflow', path: 'workflowId' },
      { header: 'description', path: 'toolDescription' },
      { header: 'updated', path: 'updatedAt', format: 'timestamp' },
    ],
  },
  undeployWorkflowMcpTool: {
    confirm: 'This withdraws the tool, and any agent calling it loses access.',
  },
  duplicateWorkflow: {
    flags: { folderPath: FOLDER_PATH_FLAG },
  },
  // Graph writes. None is delete-shaped by name, so neither destructive sweep
  // reaches them, yet each can discard work: a state replace overwrites the
  // whole draft with no conflict detection, an operations batch carries a
  // `delete` arm, and a variables patch replaces the set.
  /**
   * The derived names read wrong here. `deriveCommandPath` calls a `GET` a
   * `list` unless the path ends in a parameter, but `/workflows/[id]/state` is
   * one graph, not a page of them; and `POST` derives to `create`, which
   * describes neither replacing a graph nor applying a batch of edits to one.
   * Each name is the operation's own verb instead.
   */
  getWorkflowState: { command: 'workflows state get' },
  getWorkflowOutline: {
    command: 'workflows outline',
    describe: 'Show a workflow’s draft as a compact read-only outline',
    dataKeys: true,
  },
  getWorkflowSource: {
    command: 'workflows source get',
    describe: 'Show a workflow’s draft as TypeScript source with its identity lock',
    // `workflow-source-get.ts` resolves a name to its id before the request.
    pathArgumentNames: { workflowId: 'workflow' },
  },
  /** `workflows source apply --dir <dir>` reads and writes a source directory by hand. */
  applyWorkflowSource: { hidden: true },
  /** `workflows source status --dir <dir>` reads a plan of a source directory by hand. */
  planWorkflowSource: { hidden: true },
  // The ETag revalidation header is for a client that caches the catalog, as `workflows source
  // get --dir` does by hand; a one-off read has no cached hash to send.
  getSourceCatalog: {
    command: 'workflows source catalog',
    describe: 'Show the block catalog workflow source is checked against',
    profileWorkspacePath: true,
    flags: {
      'if-none-match': { omit: true },
      workflowId: {
        ...WORKFLOW_FLAG,
        describe:
          'Workflow id, or its exact name: adds every block type already placed in it, the ones the caller could not add marked `addable: false`',
      },
    },
  },
  /** `workflows source create --dir <dir>` reads and writes a source directory by hand. */
  createWorkflowFromSource: { hidden: true },
  /** `workspaces source get|apply --dir <dir>` read and write a workspace directory by hand. */
  getWorkspaceSource: { hidden: true },
  applyWorkspaceSource: { hidden: true },
  /** `workspaces source status --dir <dir>` reads a plan of a workspace directory by hand. */
  planWorkspaceSource: { hidden: true },
  /** The staging `workspaces source apply` runs before its one apply. */
  findMissingWorkspaceSourceBlobs: { hidden: true },
  stageWorkspaceSourceBlobs: { hidden: true },
  /** One document, not a page: a source get or create writes it as `workspace.d.ts`. */
  getSourceResources: {
    command: 'workflows source resources',
    profileWorkspacePath: true,
    describe:
      'List the tables, knowledge bases, credentials, workflows, skills, custom tools, MCP servers, files and env names source can name',
  },
  replaceWorkflowState: {
    command: 'workflows state replace',
    confirm: 'This replaces the entire draft graph and cannot be undone.',
  },
  getBlock: { helpText: BLOCK_DETAIL_GUIDE },
  applyWorkflowOperations: {
    command: 'workflows operations apply',
    describe: 'Edit a workflow’s blocks, connections and settings with a batch of operations',
    helpText: WORKFLOW_OPERATIONS_GUIDE,
    confirm:
      'This edits the draft graph: the batch adds, edits, or deletes blocks and their edges as written.',
    flags: {
      dry: { hiddenAliases: ['dry-run'] },
      operations: {
        json: true,
        describe: WORKFLOW_OPERATIONS_HELP,
        example: `'[{"operation_type":"edit","block_id":"<id>","params":{"name":"New name"}}]'`,
      },
      setBlockEnabled: { json: true, describe: WORKFLOW_SET_BLOCK_ENABLED_HELP },
    },
  },
  applyWorkflowVariables: {
    confirm:
      'This applies the listed variable changes; variables omitted from the operations remain unchanged.',
    flags: {
      operations: { json: true, describe: WORKFLOW_VARIABLE_OPERATIONS_HELP },
    },
  },
  compareWorkflowVersions: { command: 'workflows versions compare' },
  // A revert is a graph write too: it overwrites the draft with an older
  // deployment's graph. Nothing about the name says "delete", so the destructive
  // sweep does not reach it, and the work it discards is whatever is in the
  // draft right now.
  revertWorkflowVersion: {
    confirm: 'This overwrites the draft graph with the selected version and cannot be undone.',
  },
  deployWorkflow: { acceptsYes: true },
  // A rollback is the deployed counterpart of that revert, and the more
  // consequential of the two: a revert only rewrites the draft, while this
  // changes which version production serves. Gating the draft write and not the
  // live one had it backwards.
  rollbackWorkflow: {
    confirm:
      'This changes which deployed version runs in production for every API and chat consumer.',
  },
  // The same application operation as `rollback`, under a different transition:
  // both switch production away from the version the caller last chose. Gating
  // one and not the other was an accident of naming, not a policy.
  activateWorkflowVersion: {
    confirm:
      'This changes which deployed version runs in production for every API and chat consumer.',
  },
  // POST derives to `... create`, which creates nothing here. Named for the
  // operation instead, matching the shipped `files move`.
  moveWorkflows: {
    command: 'workflows move',
    flags: {
      workflowIds: { name: 'workflow', list: true },
      // The destination, which its two siblings both spell `--to`. Under
      // `--folder` it read as the selection being moved — the sense the flag
      // of that name genuinely has one command over, on `tables move`.
      folderPath: {
        ...FOLDER_PATH_INPUT,
        name: 'to',
        renamedFrom: ['folder'],
        describe: 'Destination folder path; / moves the workflows to the workspace root',
      },
    },
  },
  moveTables: {
    command: 'tables move',
    flags: {
      // Folders being moved, not a destination: the generic path blurb the
      // shared constant carries answers the format question and leaves the
      // one that matters beside `--to`.
      folderPaths: {
        ...FOLDER_PATHS_FLAG,
        describe: 'Table folders to move, by path as shown in the app; the leading / is optional',
      },
      targetFolderPath: TARGET_FOLDER_PATH_FLAG,
    },
  },
  // `PATCH /rows` is already the filter form (`updateRowsByFilter`,
  // one payload applied to every match). This is the AIP-234 batch — a distinct
  // payload per listed row — so it needs a name that says "each", not a second
  // `batch-`/`bulk-` spelling one word apart from its neighbour.
  bulkUpdateTableRows: {
    command: 'tables rows update-each',
    describe: 'Apply a distinct patch to each listed row',
  },
  bulkDeleteTables: {
    // `batch-`, not `bulk-`: `tables delete` exists, so this is the same
    // collision rename as `files batch-delete` above and takes the same word.
    command: 'tables batch-delete',
    flags: { folderPaths: FOLDER_PATHS_FLAG },
    confirm:
      'This archives the selected tables and folders, including their rows. Restore eligible tables with `tables restore`.',
  },
  searchFileContent: {
    flags: {
      folderPaths: {
        ...FOLDER_PATHS_FLAG,
        describe:
          'Folders to search, by path as shown in the app; omit to search the whole workspace',
      },
      includeSubfolders: {
        boolean: true,
        negatable: true,
        describe: 'Whether each folder scope includes nested folders; on by default',
      },
    },
    itemsPath: 'results',
    columns: [
      { header: 'file', path: 'fileId' },
      { header: 'line', path: 'lineNumber' },
      { header: 'text' },
    ],
  },
  searchKnowledge: {
    // Accepts a string or an array on the wire; the CLI always sends the array.
    flags: {
      knowledgeBaseIds: { name: 'kb', list: true, describe: 'Knowledge base ID (repeatable)' },
      query: { describe: 'Text to search for' },
      tagFilters: {
        json: true,
        describe: 'Tag filters as [{"tagName":"...","operator":"...","value":"..."}]',
      },
      searchMode: {
        choices: ['vector', 'hybrid'],
        describe: 'Search algorithm',
      },
    },
    itemsPath: 'results',
    columns: [
      { header: 'score', path: 'similarity', format: 'score' },
      { header: 'document', path: 'documentName' },
      { header: 'chunk', path: 'chunkIndex' },
      { header: 'content' },
    ],
  },

  upsertTableRow: {
    describe: 'Insert a row, or replace the one matching a unique column',
    flags: {
      data: { json: true },
      conflictTarget: { name: 'on', describe: 'Unique column to resolve the conflict against' },
    },
    columns: [{ header: 'id' }, { header: 'operation' }],
  },
  queryRows: {
    command: 'tables rows query',
    describe: 'Query rows with a filter and sort',
    flags: {
      includeRunState: {
        describe:
          'Include per-workflow-group run outcomes on every row. Off by default. Each request above 2 MiB of run state returns 413; request fewer rows or omit run state. CLI --limit 0 still fetches bounded pages.',
      },
      predicate: { name: 'filter', json: true, describe: TABLE_FILTER_HELP },
      sort: { json: true, describe: TABLE_SORT_HELP },
    },
    // A row's cells live under `data`; without this the table showed an id and
    // two timestamps per row and none of the content anyone ran the query for.
    expand: 'data',
  },
  createTableRows: {
    bodyVariants: [
      {
        name: 'data',
        property: 'data',
        kind: 'object',
        describe: 'One row keyed by column name',
      },
      {
        name: 'rows',
        property: 'rows',
        kind: 'array',
        describe: 'Several rows keyed by column name',
      },
    ],
  },
  createTable: {
    flags: {
      name: { describe: TABLE_NAME_HELP },
      folderPath: FOLDER_PATH_FLAG,
      schema: { json: true },
    },
  },
  updateTable: {
    variants: [moveResource('tables mv', 'table')],
    flags: {
      name: { describe: TABLE_NAME_HELP },
      folderPath: FOLDER_PATH_FLAG,
    },
  },
  createFile: {
    flags: {
      folderPath: FOLDER_PATH_FLAG,
      content: {
        describe:
          'Initial file content. Omit or send an empty string for a zero-byte file. The complete JSON request is capped at 10 MiB, including encoding and the envelope; the separate decoded-file limit is 50 MiB. For larger payloads, use `sim files upload <path>`',
      },
    },
  },
  copyFileItems: {
    command: 'files copy',
    flags: {
      source: { json: true, describe: 'Source owner and selected fileIds or folderIds' },
      destination: { json: true, describe: 'Destination owner and optional folderId' },
    },
  },
  renameProjectFile: { command: 'projects files rename' },
  listProjectFileFolders: {
    command: 'projects files folders list',
    columns: [{ header: 'id' }, { header: 'name' }, { header: 'parent', path: 'parentId' }],
  },
  createProjectFileFolder: { command: 'projects files folders create' },
  updateProjectFileFolder: { command: 'projects files folders update' },
  restoreProjectFileFolder: { command: 'projects files folders restore' },
  searchProjectFileContent: {
    command: 'projects files search',
    flags: {
      folderPaths: FOLDER_PATHS_FLAG,
      includeSubfolders: { boolean: true, negatable: true },
    },
    itemsPath: 'results',
    columns: [
      { header: 'file', path: 'fileId' },
      { header: 'line', path: 'lineNumber' },
      { header: 'text' },
    ],
  },
  moveProjectFileItems: {
    command: 'projects files move',
    flags: {
      fileIds: { list: true },
      folderIds: { list: true },
      targetFolderPath: TARGET_FOLDER_PATH_FLAG,
    },
  },
  archiveProjectFileItems: {
    command: 'projects files archive',
    confirm: 'This archives the selected Project files and folders, including folder contents.',
    flags: { fileIds: { list: true }, folderIds: { list: true } },
  },
  restoreProjectFile: { command: 'projects files restore' },
  createProjectFile: {
    command: 'projects files create',
    flags: { folderPath: FOLDER_PATH_FLAG },
  },
  updateProjectFileContent: {
    command: 'projects files set-content',
    describe: 'Replace a shared Project file’s contents',
    flags: { encoding: { choices: ['utf-8', 'base64'], describe: 'Content encoding' } },
  },
  readProjectFileContent: {
    command: 'projects files source',
    describe: 'Download the stored source bytes of a Project file',
  },
  createKnowledgeBase: { flags: { folderPath: FOLDER_PATH_FLAG } },
  updateKnowledgeBase: {
    variants: [moveResource('knowledge mv', 'knowledge base')],
    flags: { folderPath: FOLDER_PATH_FLAG },
  },
  createWorkflow: {
    helpText: `
The new workflow's draft holds one Start block (start_trigger, named Start): connect the
blocks you add from it.`,
    flags: {
      folderPath: {
        ...FOLDER_PATH_FLAG,
        describe:
          'Existing folder path (leading / optional); create it first with sim workflows mkdir <path>',
      },
    },
  },
  updateWorkflow: {
    variants: [moveResource('workflows mv', 'workflow')],
    flags: { folderPath: FOLDER_PATH_FLAG },
  },
  importWorkflow: { workspaceOperation: true, flags: { folderPath: FOLDER_PATH_FLAG } },
  previewWorkflowImport: {
    command: 'workflows import-preview',
    flags: { folderPath: FOLDER_PATH_FLAG },
  },
  previewWorkspaceFork: { command: 'workspaces fork-preview', profileWorkspacePath: true },
  forkWorkspace: {
    command: 'workspaces fork',
    profileWorkspacePath: true,
    workspaceOperation: true,
  },
  previewWorkspacePush: { command: 'workspaces push-preview', profileWorkspacePath: true },
  pushWorkspace: {
    command: 'workspaces push',
    profileWorkspacePath: true,
    workspaceOperation: true,
    confirm: 'This replaces target workflows and may archive targets whose sources were deleted.',
    flags: { confirm: { omit: true } },
  },
  previewWorkspacePull: { command: 'workspaces pull-preview', profileWorkspacePath: true },
  pullWorkspace: {
    command: 'workspaces pull',
    profileWorkspacePath: true,
    workspaceOperation: true,
    confirm: 'This replaces target workflows and may archive targets whose sources were deleted.',
    flags: { confirm: { omit: true } },
  },
  getWorkspaceForkAvailability: {
    command: 'workspaces fork-availability',
    profileWorkspacePath: true,
  },
  getWorkspaceForkLineage: { command: 'workspaces lineage', profileWorkspacePath: true },
  listWorkspaceForkChildren: { command: 'workspaces children', profileWorkspacePath: true },
  listWorkspaceForkResources: { command: 'workspaces fork-resources', profileWorkspacePath: true },
  getWorkspaceForkMappings: { command: 'workspaces mappings get', profileWorkspacePath: true },
  updateWorkspaceForkMappings: {
    command: 'workspaces mappings update',
    profileWorkspacePath: true,
  },
  rollbackWorkspaceFork: {
    command: 'workspaces fork-rollback',
    profileWorkspacePath: true,
    confirm: 'This restores the latest sync using its prior deployed versions.',
  },
  unlinkWorkspaceFork: {
    command: 'workspaces unlink',
    profileWorkspacePath: true,
    confirm: 'This removes the fork relationship and its persisted mappings.',
  },
  updateWorkspaceForkExclusions: {
    command: 'workspaces sync-exclusions',
    profileWorkspacePath: true,
    flags: { workflowIds: { name: 'workflow', list: true } },
  },
  getWorkspaceOperation: { command: 'workspaces operations get', profileWorkspacePath: true },
  listWorkspaceOperations: { command: 'workspaces operations list', profileWorkspacePath: true },
  listSelector: { command: 'selectors list' },
  getSelector: { command: 'selectors get' },
  createCustomTool: { flags: { schema: { json: true, describe: CUSTOM_TOOL_SCHEMA_HELP } } },
  updateCustomTool: { flags: { schema: { json: true, describe: CUSTOM_TOOL_SCHEMA_HELP } } },
  // A dependency set is typed one specifier at a time or pasted from a
  // requirements file, so each list takes space-separated values or `@path`
  // with one entry per line; a specifier holds commas (`requests>=2,<3`), so
  // the dependency lists keep them (`listValues: 'text'`). The package lists are
  // manifests: a requirements file carries blank lines and `#` comments, which
  // the API ignores, so the reader drops them instead of refusing the file.
  createSandbox: {
    flags: {
      dependencies: { list: true, manifest: true, listValues: 'text' },
      cliTools: { list: true },
      systemPackages: { list: true, manifest: true },
    },
  },
  updateSandbox: {
    flags: {
      dependencies: { list: true, manifest: true, listValues: 'text' },
      cliTools: { list: true },
      systemPackages: { list: true, manifest: true },
    },
  },

  listTables: {
    flags: { folderPath: FOLDER_PATH_FLAG },
    columns: [
      { header: 'id' },
      { header: 'name' },
      FOLDER_COLUMN,
      { header: 'rows', path: 'rowCount' },
      { header: 'updated', path: 'updatedAt', format: 'timestamp' },
    ],
  },
  listWorkflows: {
    flags: { folderPath: FOLDER_PATH_FLAG },
    columns: [
      { header: 'id' },
      { header: 'name' },
      FOLDER_COLUMN,
      { header: 'deployed', path: 'isDeployed', format: 'bool' },
      { header: 'runs', path: 'runCount' },
      { header: 'last run', path: 'lastRunAt', format: 'timestamp' },
    ],
  },
  listFiles: {
    flags: {
      folderPath: { ...FOLDER_PATH_FLAG, hiddenAliases: ['path'] },
      // The same server-side string union as the four folder deletes, and the
      // one place the terminal override was missed: `--recursive` alone read
      // as "argument missing" and only `--recursive yes` worked, on the flag
      // spelled as a bare switch everywhere else in the CLI.
      // Unlike the folder deletes, this one is on unless told otherwise: the
      // API turns it on as soon as `--search` is set, so the negation is the
      // only way to search a folder without descending into it.
      recursive: { boolean: true, negatable: true },
    },
    columns: [
      { header: 'id' },
      { header: 'name' },
      // Files live in folders, so the folder is the difference between two
      // identically-named rows.
      FOLDER_COLUMN,
      { header: 'size', format: 'bytes' },
      { header: 'type' },
      { header: 'uploaded by', path: 'uploadedByEmail' },
      { header: 'uploaded', path: 'uploadedAt', format: 'timestamp' },
    ],
  },
  listProjectFiles: {
    command: 'projects files list',
    flags: {
      folderPath: FOLDER_PATH_FLAG,
      recursive: { boolean: true, negatable: true },
    },
    columns: [
      { header: 'id' },
      { header: 'name' },
      FOLDER_COLUMN,
      { header: 'size', format: 'bytes' },
      { header: 'type' },
      { header: 'creator', path: 'uploadedBy' },
      { header: 'uploaded', path: 'uploadedAt', format: 'timestamp' },
    ],
  },
  getProjectFileMetadata: {
    command: 'projects files describe',
    describe: 'Show Project file metadata and ownership',
  },
  listTableRows: { expand: 'data' },
  listKnowledgeBases: {
    flags: { folderPath: FOLDER_PATH_FLAG },
    columns: [
      { header: 'id' },
      { header: 'name' },
      FOLDER_COLUMN,
      { header: 'docs', path: 'docCount' },
      { header: 'tokens', path: 'tokenCount' },
      { header: 'model', path: 'embeddingModel' },
    ],
  },
  // Every command whose `[id]` is the parent knowledge base rather than the
  // thing being acted on names it in its own help and error messages. `update`
  // and `tags list` were left out, so the same value was `<id>` on one command
  // and `<knowledgeBaseId>` on its neighbours.
  getKnowledgeDocument: { pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT },
  updateKnowledgeDocument: {
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
    // `retryProcessing` is `z.literal(true)` and must travel alone, so the
    // generated `--no-retry-processing` sends `retryProcessing: false` as the
    // whole request: a payload that asks for nothing and that the route
    // rejects. `boolean` suppresses the negation.
    flags: { retryProcessing: { boolean: true } },
  },
  listKnowledgeTags: { pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT },
  createKnowledgeTag: {
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
    flags: {
      // The default is silent in help, and it is the field a rejected
      // `--tag-slot` is blamed on: `--tag-slot number3` alone fails with `not
      // valid for field type "text"`, naming a type the caller never typed.
      fieldType: {
        describe:
          'Value type stored in the slot; it decides which slots are usable and which filter operators apply. Defaults to text, so a number, date, or boolean slot must name its type here. Slot capacity per type: text 7, number 5, date 2, boolean 3',
      },
    },
  },
  updateKnowledgeTag: { pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT },
  deleteKnowledgeTag: {
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
    confirm: 'This deletes the tag and clears its values on every document and chunk.',
  },
  // Both derive off their trailing segment (`knowledge next-slot list`,
  // `knowledge usage list`), which loses the `tags` group they belong to and
  // reads as a resource the API does not have.
  getNextKnowledgeTagSlot: {
    command: 'knowledge tags next-slot',
    describe: 'Show which tag slot a create would take for a field type',
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
  },
  listKnowledgeTagUsage: {
    command: 'knowledge tags usage',
    describe: 'Show how many documents and chunks carry each tag',
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
  },
  addWorkspaceFilesToKnowledgeBase: {
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
    describe: 'Index files the workspace already stores',
    flags: {
      fileReferences: {
        name: 'file',
        list: true,
        listValues: 'fileReferences',
        describe: 'Workspace file ID or canonical files/<folder>/<name> path (repeatable)',
      },
    },
  },
  listKnowledgeChunks: {
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
    columns: [
      { header: 'id' },
      { header: 'index', path: 'chunkIndex' },
      { header: 'tokens', path: 'tokenCount' },
      { header: 'enabled' },
    ],
  },
  createKnowledgeChunk: { pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT },
  getKnowledgeChunk: { pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT },
  updateKnowledgeChunk: { pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT },
  deleteKnowledgeChunk: {
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
    confirm: 'This deletes the chunk and its embedding.',
  },
  listKnowledgeDocuments: {
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
    columns: [
      { header: 'id' },
      { header: 'filename' },
      { header: 'size', path: 'fileSize', format: 'bytes' },
      { header: 'status', path: 'processingStatus' },
      { header: 'chunks', path: 'chunkCount' },
    ],
  },
  // Without these the inferred fallback dumps every scalar field — 20 columns
  // for an MCP server, including `hasOauthClientSecret`.
  listMcpServers: {
    columns: [
      { header: 'id' },
      { header: 'name' },
      { header: 'transport' },
      { header: 'url' },
      { header: 'status', path: 'connectionStatus' },
      { header: 'tools', path: 'toolCount' },
      { header: 'enabled', format: 'bool' },
    ],
  },
  listSkills: {
    columns: [
      { header: 'id' },
      { header: 'name' },
      { header: 'description' },
      { header: 'built-in', path: 'readOnly', format: 'bool' },
    ],
  },
  discoverWorkspaceAccessRequests: {
    command: 'workspaces access-requests discover',
    profileWorkspacePath: true,
    columns: [
      { header: 'label' },
      { header: 'target' },
      { header: 'state' },
      { header: 'pending', path: 'pendingRequestId' },
    ],
  },
  listMyWorkspaceAccessRequests: {
    command: 'workspaces access-requests mine',
    profileWorkspacePath: true,
    columns: ACCESS_REQUEST_COLUMNS,
  },
  createWorkspaceAccessRequest: {
    command: 'workspaces access-requests create',
    profileWorkspacePath: true,
  },
  cancelWorkspaceAccessRequest: {
    command: 'workspaces access-requests cancel',
    profileWorkspacePath: true,
  },
  listOrganizationWebhooks: {
    command: 'organizations webhooks list',
    pathFlags: ORGANIZATION_FLAG,
    columns: [
      { header: 'id' },
      { header: 'url' },
      { header: 'enabled', format: 'bool' },
      { header: 'failing', path: 'failingSince', format: 'timestamp' },
      { header: 'created', path: 'createdAt', format: 'timestamp' },
    ],
  },
  createOrganizationWebhook: {
    command: 'organizations webhooks create',
    pathFlags: ORGANIZATION_FLAG,
  },
  getOrganizationWebhook: { command: 'organizations webhooks get', pathFlags: ORGANIZATION_FLAG },
  updateOrganizationWebhook: {
    command: 'organizations webhooks update',
    pathFlags: ORGANIZATION_FLAG,
  },
  deleteOrganizationWebhook: {
    command: 'organizations webhooks delete',
    pathFlags: ORGANIZATION_FLAG,
    confirm: 'This deletes the endpoint and its delivery history. Pending deliveries are not sent.',
  },
  rotateOrganizationWebhookSecret: {
    command: 'organizations webhooks rotate-secret',
    pathFlags: ORGANIZATION_FLAG,
  },
  listOrganizationWebhookDeliveries: {
    command: 'organizations webhooks deliveries list',
    pathFlags: ORGANIZATION_FLAG,
    columns: [
      { header: 'id' },
      { header: 'event', path: 'eventType' },
      { header: 'status' },
      { header: 'attempts' },
      { header: 'created', path: 'createdAt', format: 'timestamp' },
    ],
  },
  redeliverOrganizationWebhook: {
    command: 'organizations webhooks deliveries redeliver',
    pathFlags: ORGANIZATION_FLAG,
  },
  discoverOrganizationAccessRequests: {
    command: 'organizations access-requests discover',
    pathFlags: ORGANIZATION_FLAG,
    columns: [
      { header: 'label' },
      { header: 'target' },
      { header: 'state' },
      { header: 'pending', path: 'pendingRequestId' },
    ],
  },
  listMyOrganizationAccessRequests: {
    command: 'organizations access-requests mine',
    pathFlags: ORGANIZATION_FLAG,
    columns: ACCESS_REQUEST_COLUMNS,
  },
  createOrganizationAccessRequest: {
    command: 'organizations access-requests create',
    pathFlags: ORGANIZATION_FLAG,
  },
  cancelOrganizationAccessRequest: {
    command: 'organizations access-requests cancel',
    pathFlags: ORGANIZATION_FLAG,
  },
  listOrganizationAccessRequests: {
    command: 'organizations access-requests list',
    pathFlags: ORGANIZATION_FLAG,
    columns: ACCESS_REQUEST_COLUMNS,
  },
  previewOrganizationAccessRequest: {
    command: 'organizations access-requests preview',
    pathFlags: ORGANIZATION_FLAG,
  },
  resolveOrganizationAccessRequest: {
    command: 'organizations access-requests resolve',
    pathFlags: ORGANIZATION_FLAG,
  },
  getOrganizationAccessRequestSettings: {
    command: 'organizations access-requests settings get',
    pathFlags: ORGANIZATION_FLAG,
  },
  updateOrganizationAccessRequestSettings: {
    command: 'organizations access-requests settings update',
    pathFlags: ORGANIZATION_FLAG,
  },
  createWorkspaceInvitations: {
    command: 'workspaces invitations create',
    profileWorkspacePath: true,
    flags: { emails: { list: true } },
  },
  getWorkspacePermissionConfig: {
    command: 'workspaces permission-config',
    profileWorkspacePath: true,
  },
  listOrganizationInvitationWorkspaces: {
    command: 'organizations invitations workspaces',
    pathFlags: ORGANIZATION_FLAG,
    columns: [
      { header: 'id' },
      { header: 'name' },
      { header: 'permission' },
      { header: 'archived', path: 'archivedAt', format: 'timestamp' },
    ],
  },
  getOrganizationMemberUsageLimit: {
    command: 'organizations members usage-limit get',
    pathFlags: ORGANIZATION_FLAG,
  },
  updateOrganizationMemberUsageLimit: {
    command: 'organizations members usage-limit update',
    pathFlags: ORGANIZATION_FLAG,
  },
  getOrganizationDefaultMemberUsageLimit: {
    command: 'organizations usage-limits default get',
    pathFlags: ORGANIZATION_FLAG,
  },
  updateOrganizationDefaultMemberUsageLimit: {
    command: 'organizations usage-limits default set',
    pathFlags: ORGANIZATION_FLAG,
  },
  getOrganizationWorkspaceBudget: {
    command: 'organizations workspaces usage-limit get',
    pathFlags: ORGANIZATION_FLAG,
  },
  setOrganizationWorkspaceBudget: {
    command: 'organizations workspaces usage-limit set',
    pathFlags: ORGANIZATION_FLAG,
  },
  clearOrganizationWorkspaceBudget: {
    command: 'organizations workspaces usage-limit clear',
    pathFlags: ORGANIZATION_FLAG,
  },
  getWorkspaceBudget: {
    command: 'workspaces usage-limit get',
    profileWorkspacePath: true,
  },
  getOrganizationUsageSummary: {
    command: 'organizations usage summary',
    pathFlags: ORGANIZATION_FLAG,
  },
  getOrganizationUsageBreakdown: {
    command: 'organizations usage breakdown',
    pathFlags: ORGANIZATION_FLAG,
  },
  getOrganizationSearchRequests: {
    command: 'organizations usage search-requests',
    pathFlags: ORGANIZATION_FLAG,
  },
  listOrganizationUsageEvents: {
    command: 'organizations usage events',
    pathFlags: ORGANIZATION_FLAG,
  },
  listMeetings: {
    command: 'meetings list',
    pathFlags: ORGANIZATION_FLAG,
    columns: [
      { header: 'id' },
      { header: 'title' },
      { header: 'owner', path: 'owner.name' },
      { header: 'status' },
      { header: 'started', path: 'startedAt', format: 'timestamp' },
    ],
  },
  getMeeting: { command: 'meetings get', pathFlags: ORGANIZATION_FLAG },
  readMeetingTranscript: {
    command: 'meetings transcript',
    pathFlags: ORGANIZATION_FLAG,
    columns: [
      { header: 'line', path: 'lineNumber' },
      { header: 'source' },
      { header: 'speaker', path: 'speakerLabel' },
      { header: 'text' },
    ],
  },
  listOrganizations: {
    command: 'organizations list',
    columns: [{ header: 'id' }, { header: 'name' }, { header: 'role' }],
  },
  getOrganization: { command: 'organizations get' },
  searchOrganization: {
    command: 'organizations search run',
    pathFlags: ORGANIZATION_FLAG,
    flags: {
      query: { describe: 'Text to search for' },
      documentIds: {
        name: 'document',
        list: true,
        describe: 'Document ID to search in (repeatable)',
      },
      nativeQueries: {
        json: true,
        describe: 'Queries in a source’s own language, as [{"provider":"...","query":"..."}]',
      },
    },
    itemsPath: 'results',
    columns: [
      { header: 'source', path: 'connectorType' },
      { header: 'title' },
      { header: 'date', path: 'sourceDate' },
      { header: 'link', path: 'citationUrl' },
    ],
  },
  listSearchIntegrations: {
    command: 'organizations search integrations list',
    pathFlags: ORGANIZATION_FLAG,
    columns: [
      { header: 'integration', path: 'connectorType' },
      { header: 'enabled', format: 'bool' },
      { header: 'access', path: 'accessMode' },
      { header: 'available', format: 'bool' },
    ],
  },
  updateSearchIntegration: {
    command: 'organizations search integrations update',
    pathFlags: ORGANIZATION_FLAG,
    confirm: 'This changes what everyone in the organization can search.',
  },
  listCustomSearchSources: {
    command: 'organizations search custom-sources list',
    pathFlags: ORGANIZATION_FLAG,
    columns: [
      { header: 'id' },
      { header: 'name' },
      { header: 'status' },
      { header: 'account', path: 'account.status' },
    ],
  },
  inspectCustomSearchSource: {
    command: 'organizations search custom-sources inspect',
    pathFlags: ORGANIZATION_FLAG,
  },
  createCustomSearchSource: {
    command: 'organizations search custom-sources create',
    pathFlags: ORGANIZATION_FLAG,
    flags: {
      oauthClientSecret: {
        textSource: true,
        describe: 'OAuth client secret (or @file, @- for stdin)',
      },
      headers: {
        json: true,
        describe: 'Extra headers, as [{"name":"...","value":"..."}]',
      },
    },
  },
  getCustomSearchSource: {
    command: 'organizations search custom-sources get',
    pathFlags: ORGANIZATION_FLAG,
  },
  updateCustomSearchSource: {
    command: 'organizations search custom-sources update',
    pathFlags: ORGANIZATION_FLAG,
    flags: {
      oauthClientId: { nullable: true },
      oauthClientSecret: {
        textSource: true,
        nullable: true,
        describe: 'OAuth client secret (or @file, @- for stdin)',
      },
      headers: {
        json: true,
        describe: 'Extra headers, as [{"name":"...","value":"..."}]',
      },
    },
    confirm:
      'Any change besides the name disconnects everyone from the source. A new address also removes its tool choices and search setup.',
  },
  deleteCustomSearchSource: {
    command: 'organizations search custom-sources delete',
    pathFlags: ORGANIZATION_FLAG,
    confirm: 'This removes the source and disconnects everyone from it.',
  },
  enableCustomSearchSource: {
    command: 'organizations search custom-sources enable',
    pathFlags: ORGANIZATION_FLAG,
    confirm: 'This lets everyone in the organization use the source.',
  },
  disableCustomSearchSource: {
    command: 'organizations search custom-sources disable',
    pathFlags: ORGANIZATION_FLAG,
    confirm: 'This stops everyone in the organization from using the source.',
  },
  describeCustomSearchSourceTools: {
    command: 'organizations search custom-sources tools list',
    pathFlags: ORGANIZATION_FLAG,
    flags: {
      names: {
        name: 'tool',
        list: true,
        describe: 'Tool to show with its inputs (repeatable). Omit to list every read tool',
      },
    },
  },
  refreshCustomSearchSourceTools: {
    command: 'organizations search custom-sources tools refresh',
    pathFlags: ORGANIZATION_FLAG,
  },
  updateCustomSearchSourceTools: {
    command: 'organizations search custom-sources tools update',
    pathFlags: ORGANIZATION_FLAG,
    flags: {
      tools: {
        json: true,
        describe:
          'Marks, as [{"name":"...","effect":"read","version":"..."}]. Use effect null to turn a tool off',
      },
    },
    confirm: 'This changes which tools everyone in the organization can use.',
  },
  callCustomSearchSourceTool: {
    command: 'organizations search custom-sources tools call',
    pathFlags: ORGANIZATION_FLAG,
    flags: { arguments: { json: true } },
  },
  getCustomSearchSourceSetup: {
    command: 'organizations search custom-sources setup get',
    pathFlags: ORGANIZATION_FLAG,
  },
  tryCustomSearchSourceSetup: {
    command: 'organizations search custom-sources setup try',
    pathFlags: ORGANIZATION_FLAG,
    flags: {
      setup: { json: true },
      queries: { name: 'query', list: true, describe: 'Words to try (repeatable, up to 3)' },
    },
  },
  saveCustomSearchSourceSetup: {
    command: 'organizations search custom-sources setup save',
    pathFlags: ORGANIZATION_FLAG,
    flags: {
      setup: { json: true },
      queries: { name: 'query', list: true, describe: 'Words to try (repeatable, up to 3)' },
    },
    confirm: 'This replaces how everyone in the organization searches the source.',
  },
  deleteCustomSearchSourceSetup: {
    command: 'organizations search custom-sources setup delete',
    pathFlags: ORGANIZATION_FLAG,
    confirm: 'This stops Search from using the source.',
  },
  prepareSearchSources: {
    command: 'organizations search sources prepare',
    pathFlags: ORGANIZATION_FLAG,
  },
  listSearchSources: {
    command: 'organizations search sources list',
    pathFlags: ORGANIZATION_FLAG,
    columns: [
      { header: 'id' },
      { header: 'provider', path: 'connectorType' },
      { header: 'status' },
      { header: 'approved', format: 'bool' },
    ],
  },
  getSearchSource: { command: 'organizations search sources get', pathFlags: ORGANIZATION_FLAG },
  createSearchSource: {
    command: 'organizations search sources create',
    pathFlags: ORGANIZATION_FLAG,
    flags: { apiKey: { textSource: true } },
  },
  updateSearchSource: {
    command: 'organizations search sources update',
    pathFlags: ORGANIZATION_FLAG,
    flags: { apiKey: { textSource: true } },
    confirm: 'This updates source settings and may replace its permission grants.',
  },
  deleteSearchSource: {
    command: 'organizations search sources delete',
    pathFlags: ORGANIZATION_FLAG,
    confirm: 'This removes the source and its permission grants.',
  },
  getSearchSourcePermissions: {
    command: 'organizations search sources permissions get',
    pathFlags: ORGANIZATION_FLAG,
  },
  startSearchSourceDiscovery: {
    command: 'organizations search sources discoveries start',
    pathFlags: ORGANIZATION_FLAG,
  },
  getSearchSourceDiscovery: {
    command: 'organizations search sources discoveries get',
    pathFlags: ORGANIZATION_FLAG,
  },
  createSourcePermissionImport: {
    command: 'organizations search sources permissions imports create',
    pathFlags: ORGANIZATION_FLAG,
  },
  putSourcePermissionImportPart: {
    command: 'organizations search sources permissions imports put-part',
    pathFlags: ORGANIZATION_FLAG,
    flags: { content: { textSource: true } },
  },
  completeSourcePermissionImport: {
    command: 'organizations search sources permissions imports complete',
    pathFlags: ORGANIZATION_FLAG,
    confirm:
      'This replaces the source’s permission grants. Readers omitted from the new grants lose access.',
  },
  replaceSearchSourcePermissions: {
    command: 'organizations search sources permissions replace',
    pathFlags: ORGANIZATION_FLAG,
    confirm:
      'This replaces the source’s permission grants. Readers omitted from the new grants lose access.',
  },
  listSsoProviders: {
    command: 'organizations sso providers list',
    pathFlags: ORGANIZATION_FLAG,
    columns: [
      { header: 'provider', path: 'providerId' },
      { header: 'domain' },
      { header: 'primary', path: 'isPrimary', format: 'bool' },
      { header: 'verified', path: 'domainVerified', format: 'bool' },
    ],
  },
  getSsoProvider: {
    command: 'organizations sso providers get',
    pathFlags: ORGANIZATION_FLAG,
  },
  saveSsoProvider: {
    command: 'organizations sso providers save',
    pathFlags: ORGANIZATION_FLAG,
    flags: {
      clientSecret: {
        textSource: true,
        describe:
          'Write-only OIDC client secret; the redacted marker from providers get preserves an existing secret. Passing it inline exposes it to shell history and process listings. Required when --provider-type is oidc',
      },
    },
  },
  deleteSsoProvider: {
    command: 'organizations sso providers delete',
    pathFlags: ORGANIZATION_FLAG,
    confirm: 'This removes the identity provider used for SSO sign-in; linked accounts remain.',
  },
  setPrimarySsoProvider: {
    command: 'organizations sso providers primary',
    pathFlags: ORGANIZATION_FLAG,
  },
  getSsoPolicy: {
    command: 'organizations sso policy get',
    pathFlags: ORGANIZATION_FLAG,
  },
  updateSsoPolicy: {
    command: 'organizations sso policy update',
    pathFlags: ORGANIZATION_FLAG,
  },
  listOrganizationDomains: {
    command: 'organizations domains list',
    pathFlags: ORGANIZATION_FLAG,
    columns: [{ header: 'id' }, { header: 'domain' }, { header: 'status' }],
  },
  addOrganizationDomain: {
    command: 'organizations domains add',
    pathFlags: ORGANIZATION_FLAG,
  },
  verifyOrganizationDomain: {
    command: 'organizations domains verify',
    pathFlags: ORGANIZATION_FLAG,
  },
  removeOrganizationDomain: {
    command: 'organizations domains remove',
    pathFlags: ORGANIZATION_FLAG,
    confirm: 'This removes the domain claim and revokes verified SSO authority for its providers.',
  },
  listOrganizationWorkspaces: {
    command: 'organizations workspaces list',
    // `organizations workspaces` shipped as this list before the group gained
    // create, so naming the group still lists.
    defaultSubcommand: true,
    pathFlags: ORGANIZATION_FLAG,
    columns: [
      { header: 'id' },
      { header: 'name' },
      { header: 'kind' },
      { header: 'member', path: 'member.email' },
    ],
  },
  createOrganizationWorkspace: {
    command: 'organizations workspaces create',
    pathFlags: ORGANIZATION_FLAG,
  },
  getRetiredWorkspaceReport: {
    command: 'organizations retired-workspaces report',
    pathFlags: ORGANIZATION_FLAG,
  },
  listRetiredWorkspaceItems: {
    command: 'organizations retired-workspaces items',
    pathFlags: ORGANIZATION_FLAG,
    columns: [
      { header: 'id' },
      { header: 'name' },
      { header: 'status' },
      { header: 'usage' },
      { header: 'last used', path: 'lastUsedAt', format: 'timestamp' },
    ],
  },
  moveRetiredWorkspaceItems: {
    command: 'organizations retired-workspaces move',
    pathFlags: ORGANIZATION_FLAG,
  },
  listOrganizationMembers: {
    command: 'organizations members list',
    pathFlags: ORGANIZATION_FLAG,
    columns: [
      { header: 'user', path: 'userId' },
      { header: 'name' },
      { header: 'email' },
      { header: 'role' },
    ],
  },
  updateOrganizationMember: {
    command: 'organizations members update',
    pathFlags: ORGANIZATION_FLAG,
  },
  removeOrganizationMember: {
    command: 'organizations members remove',
    pathFlags: ORGANIZATION_FLAG,
    confirm:
      'This removes the member, revokes their organization workspace access, and ends their sessions.',
  },
  listOrganizationInvitations: {
    command: 'organizations invitations list',
    pathFlags: ORGANIZATION_FLAG,
    columns: [
      { header: 'id' },
      { header: 'email' },
      { header: 'role' },
      { header: 'membership', path: 'membershipIntent' },
      { header: 'status' },
      { header: 'expires', path: 'expiresAt', format: 'timestamp' },
    ],
  },
  createOrganizationInvitation: {
    command: 'organizations invitations create',
    pathFlags: ORGANIZATION_FLAG,
  },
  getOrganizationInvitation: {
    command: 'organizations invitations get',
    pathFlags: ORGANIZATION_FLAG,
  },
  resendOrganizationInvitation: {
    command: 'organizations invitations resend',
    pathFlags: ORGANIZATION_FLAG,
  },
  revokeOrganizationInvitation: {
    command: 'organizations invitations revoke',
    pathFlags: ORGANIZATION_FLAG,
    confirm: 'This cancels the invitation and all its workspace grants, preventing acceptance.',
  },
  updateTableView: {
    flags: { isDefault: { ...DEFAULT_FLAG.isDefault, renamedFrom: ['is-default'] } },
  },
  listAccessGrants: {
    command: 'grants list',
    pathFlags: ORGANIZATION_FLAG,
    columns: [
      { header: 'id' },
      { header: 'name' },
      { header: 'people', path: 'memberCount' },
      { header: 'ends', path: 'endsAt', format: 'timestamp' },
    ],
  },
  getAccessGrant: {
    command: 'grants get',
    pathFlags: ACCESS_GRANT_FLAGS,
  },
  createAccessGrant: {
    command: 'grants create',
    pathFlags: ORGANIZATION_FLAG,
  },
  updateAccessGrant: {
    command: 'grants update',
    pathFlags: ACCESS_GRANT_FLAGS,
    flags: { endsAt: { nullable: true }, directoryGroupId: { nullable: true } },
  },
  deleteAccessGrant: {
    command: 'grants delete',
    pathFlags: ACCESS_GRANT_FLAGS,
    confirm:
      'This permanently deletes the grant; its people lose what it gave at their next request.',
  },
  addAccessGrantMembers: {
    command: 'grants members add',
    pathFlags: ACCESS_GRANT_FLAGS,
  },
  updateAccessGrantMember: {
    command: 'grants members update',
    pathFlags: ACCESS_GRANT_FLAGS,
    flags: { endsAt: { nullable: true } },
  },
  removeAccessGrantMember: {
    command: 'grants members remove',
    pathFlags: ACCESS_GRANT_FLAGS,
    confirm: 'This takes the person off the grant; they lose what it gave at their next request.',
  },
  listAccessItemHolders: {
    command: 'grants holders',
    pathFlags: ORGANIZATION_FLAG,
    /** `--all-workspaces` reads the account-level answer, outside any workspace. */
    allWorkspaces: true,
  },
  getMemberEffectiveAccess: {
    command: 'organizations members effective-access',
    pathFlags: ORGANIZATION_FLAG,
    /** `--all-workspaces` reads the account-level answer, outside any workspace. */
    allWorkspaces: true,
  },
  listPermissionGroups: {
    command: 'permission-groups list',
    pathFlags: ORGANIZATION_FLAG,
    columns: [
      { header: 'id' },
      { header: 'name' },
      { header: 'default', path: 'isDefault', format: 'bool' },
      { header: 'updated', path: 'updatedAt', format: 'timestamp' },
    ],
  },
  getPermissionGroup: {
    command: 'permission-groups get',
    pathFlags: ORGANIZATION_FLAG,
  },
  createPermissionGroup: {
    command: 'permission-groups create',
    pathFlags: ORGANIZATION_FLAG,
    flags: DEFAULT_FLAG,
  },
  updatePermissionGroup: {
    command: 'permission-groups update',
    pathFlags: ORGANIZATION_FLAG,
    flags: DEFAULT_FLAG,
  },
  deletePermissionGroup: {
    command: 'permission-groups delete',
    pathFlags: ORGANIZATION_FLAG,
    confirm: 'This permanently deletes the permission group.',
  },
  listCustomTools: {
    columns: [
      { header: 'id' },
      // `title` and `schema.function.name` are both real and different fields
      // on this resource — the flags say `--search` matches the title and
      // `--sort-by title` orders by it — so a column headed `name` showing the
      // title named the other one.
      { header: 'title', path: 'title' },
      { header: 'description', path: 'schema.function.description' },
      { header: 'updated', path: 'updatedAt', format: 'timestamp' },
    ],
  },
  listSandboxes: {
    columns: [
      { header: 'id' },
      { header: 'name' },
      { header: 'language' },
      // `builtAt` is null under a runtime-install deployment, so the build
      // state and the last edit are what every row can show.
      { header: 'status', path: 'buildStatus' },
      { header: 'updated', path: 'updatedAt', format: 'timestamp' },
    ],
  },
  listCredentials: {
    columns: [
      { header: 'id' },
      { header: 'name', path: 'displayName' },
      { header: 'provider', path: 'providerId' },
      { header: 'updated', path: 'updatedAt', format: 'timestamp' },
    ],
  },
  // Inferred, this was eleven columns wide, four of them belonging to a detail
  // view rather than a catalogue: `docsUrl`, `helpText`,
  // `requiresClientGeneratedCredentialId` and the nested `fields` are what you
  // read once you have chosen a provider, not what you scan to choose one.
  //
  // Both ids stay, because the next command takes one or the other and which
  // depends on the row: `credentials connect` names an OAuth provider by
  // `serviceId`, while `credentials create` matches a service-account provider
  // on `providerId`. Each is empty on the kind of row that does not use it.
  listCredentialProviders: {
    // The providers group holds nothing but this list, so naming the group lists them.
    defaultSubcommand: true,
    columns: [
      { header: 'type' },
      { header: 'service', path: 'serviceId' },
      { header: 'provider', path: 'providerId' },
      { header: 'name' },
      { header: 'family', path: 'providerFamily' },
      { header: 'available', format: 'bool' },
      { header: 'description' },
    ],
  },
  listSecrets: {
    // `description` and `unredacted` trail the existing columns: `--output
    // text` is positional, so inserting ahead of `updated` would shift every
    // field a script already cuts.
    //
    // `unredacted` is the one property of a secret an operator has to be able
    // to see from a listing: it means the stored value appears in plaintext in
    // run logs, model-visible content, and publicly shared log links. Omitting
    // it left the table and text formats — the defaults — unable to answer
    // which secrets are in that state at all.
    columns: [
      { header: 'name' },
      { header: 'scope' },
      { header: 'role' },
      { header: 'updated', path: 'updatedAt', format: 'timestamp' },
      { header: 'description' },
      { header: 'unredacted', format: 'bool' },
    ],
  },
  getWorkspace: {
    profileWorkspacePath: true,
    // `mode` is not a field of the strict v2 workspace schema, so it rendered
    // an em-dash on every call; `color` and `logoUrl` are returned and were the
    // two the record left out.
    fields: WORKSPACE_FIELDS,
  },
  updateWorkspace: {
    profileWorkspacePath: true,
    fields: WORKSPACE_FIELDS,
    // Body strings are sent as typed, so this flag cannot send JSON null; the
    // literal "null" fails the path-or-HTTPS rule with a 400 rather than
    // storing anything. Clearing stays an API and MCP capability.
    flags: {
      logoUrl: {
        describe:
          'New workspace logo: a root-relative path (starting with /) or an https:// URL. To remove the logo, send logoUrl: null through the API or MCP',
      },
    },
  },
  listWorkspaceMembers: {
    command: 'workspaces members list',
    // `workspaces members` shipped as this list before the group gained update
    // and remove, so naming the group still lists.
    defaultSubcommand: true,
    describe: 'List workspace members',
    profileWorkspacePath: true,
    // `members update` and `members remove` take the user id, and the listing
    // is where a caller finds it. Appended last so the shipped text columns keep
    // their positions for scripts that read them by field.
    columns: [
      { header: 'email' },
      { header: 'name' },
      { header: 'role' },
      { header: 'external', path: 'isExternal', format: 'bool' },
      { header: 'joined', path: 'joinedAt', format: 'timestamp' },
      { header: 'user', path: 'userId' },
    ],
  },
  setWorkspaceMember: {
    command: 'workspaces members set',
    profileWorkspacePath: true,
  },
  updateWorkspaceMember: {
    command: 'workspaces members update',
    profileWorkspacePath: true,
  },
  removeWorkspaceMember: {
    command: 'workspaces members remove',
    profileWorkspacePath: true,
    confirm:
      'This removes the member’s workspace access. If it was their last workspace in the organization, their organization membership is removed and their sessions end.',
  },

  listAuditLogs: {
    allWorkspaces: true,
    flags: {
      organizationId: {
        name: 'organization',
        describe:
          'Organization whose audit trail to read; defaults to the caller’s organization. A caller that belongs to no organization, or names one it does not belong to, is refused with 403',
      },
    },
    columns: [
      { header: 'at', path: 'createdAt', format: 'timestamp' },
      { header: 'workspace', path: 'workspaceId' },
      { header: 'actor', path: 'actorEmail' },
      { header: 'action' },
      { header: 'resource', path: 'resourceName' },
      // `audit-logs get` takes this id, and the listing is the only place to
      // read one — the same reason `logs list` renders `run`.
      { header: 'id' },
    ],
  },
  getAuditLog: {
    flags: {
      organizationId: {
        name: 'organization',
        describe:
          'Organization whose audit trail to read; defaults to the caller’s organization. A caller that belongs to no organization, or names one it does not belong to, is refused with 403',
      },
    },
  },

  // Every one of these derives badly. `/files/move`, `/files/bulk-delete` and
  // `/files/[fileId]/restore` are verbs sitting where the deriver expects a
  // sub-resource, so it made them groups holding a lone `create`.
  bulkDeleteFiles: {
    // `batch-` for the bulk form, matching `tables rows batch-delete`.
    command: 'files batch-delete',
    describe: 'Delete several files at once',
    flags: {
      fileIds: {
        list: true,
        trailing: true,
        listValues: 'fileReferences',
        hiddenAliases: ['ids', 'paths'],
      },
    },
    confirm: 'This archives the listed files; restore them with `files restore`.',
  },
  getFile: {
    command: 'files describe',
    describe: 'Show file metadata and sharing status',
    fields: [
      { header: 'id' },
      { header: 'web URL', path: 'webUrl' },
      { header: 'name' },
      { header: 'size', format: 'bytes' },
      { header: 'type' },
      FOLDER_COLUMN,
      { header: 'uploaded by', path: 'uploadedByEmail' },
      { header: 'uploaded', path: 'uploadedAt', format: 'timestamp' },
      { header: 'updated', path: 'updatedAt', format: 'timestamp' },
      { header: 'version', path: 'currentVersion' },
      // v2 returns the share under `share` (null when unshared), and its flag
      // is `isActive`.
      { header: 'shared', path: 'share.isActive', format: 'bool' },
      { header: 'share URL', path: 'share.url' },
      { header: 'share auth', path: 'share.authType' },
      { header: 'allowed emails', path: 'share.allowedEmails', format: 'count' },
    ],
  },
  moveFileItems: {
    command: 'files move',
    aliases: ['mv'],
    describe: 'Move files into another folder',
    flags: {
      fileIds: { list: true },
      targetFolderPath: TARGET_FOLDER_PATH_FLAG,
    },
  },
  renameFile: {
    // Derived to `files update`, which contradicted its own summary.
    command: 'files rename',
    describe: 'Rename a file',
  },
  restoreFile: {
    // `files restore create` created nothing; it is the inverse of the delete
    // that archived the file.
    command: 'files restore',
    renamedFrom: ['files restore create'],
    describe: 'Restore an archived file',
  },
  /**
   * Version history. The deriver files `/versions/[version]/text` under a `text`
   * group and `/revert` under a lone `create`; both belong beside the list. The
   * single-version read is `describe`, matching `files describe`, because `get`
   * already means downloading content one level up (`files get`, and the
   * hand-written `files versions download`).
   */
  listFileVersions: {
    command: 'files versions list',
    describe: 'List the recorded versions of a file',
    columns: FILE_VERSION_COLUMNS,
  },
  getFileVersion: {
    command: 'files versions describe',
    describe: 'Show the metadata of one version of a file',
    fields: FILE_VERSION_FIELDS,
  },
  readFileVersionText: {
    command: 'files versions read',
    describe: 'Read the text content of one version of a file as JSON or YAML',
    document: true,
  },
  /** No confirm: a revert writes the old content as a new version, so what it replaces stays revertible. */
  revertFileVersion: {
    command: 'files versions revert',
    describe: 'Make a previous version of a file current again',
    fields: FILE_REVERT_FIELDS,
  },
  deleteFileVersion: {
    command: 'files versions delete',
    describe: 'Permanently delete a previous version of a file',
    confirm:
      'This permanently removes the version from history and schedules deletion of its stored content; storage cleanup may retry in the background.',
  },
  listProjectFileVersions: {
    command: 'projects files versions list',
    describe: 'List the recorded versions of a shared Project file',
    columns: FILE_VERSION_COLUMNS,
  },
  getProjectFileVersion: {
    command: 'projects files versions describe',
    describe: 'Show the metadata of one version of a shared Project file',
    fields: FILE_VERSION_FIELDS,
  },
  readProjectFileVersionContent: {
    command: 'projects files versions source',
    describe: 'Download the stored source bytes of a Project file version',
  },
  revertProjectFileVersion: {
    command: 'projects files versions revert',
    describe: 'Make a previous version of a shared Project file current again',
    fields: FILE_REVERT_FIELDS,
  },
  deleteProjectFileVersion: {
    command: 'projects files versions delete',
    describe: 'Permanently delete a previous version of a shared Project file',
    confirm: 'This permanently deletes the version and its stored content.',
  },
  // Left to derive, the folder restore lands under `files restore` and turns
  // that leaf back into a group holding a lone `create` — the exact shape the
  // rename above exists to remove. It belongs beside the other folder verbs.
  restoreFileFolder: {
    command: 'files folders restore',
    positionals: ['path'],
    flags: { path: FOLDER_PATH_INPUT },
    describe: 'Restore an archived file folder',
  },
  /**
   * The restore family mirrors `restoreFile`/`restoreFileFolder` above: a
   * `restore create` created nothing, and leaving the folder restore to derive
   * collides with the resource restore on the same leaf.
   */
  restoreTable: {
    command: 'tables restore',
    describe: 'Restore an archived table',
  },
  restoreTableFolder: {
    command: 'tables folders restore',
    positionals: ['path'],
    flags: { path: FOLDER_PATH_INPUT },
    describe: 'Restore an archived table folder',
  },
  restoreKnowledgeBase: {
    command: 'knowledge restore',
    describe: 'Restore an archived knowledge base',
  },
  restoreWorkflow: {
    command: 'workflows restore',
    describe: 'Restore an archived workflow',
  },
  cancelTableDispatch: {
    // `delete` reads as removing a record; this stops a run that is under way.
    command: 'tables dispatches cancel',
    describe: 'Cancel a running dispatch',
    confirm:
      'This stops the dispatch. Cells already scheduled to run still run — use `tables cancel-runs` to stop those.',
  },
  replaceWorkflowChatDeployment: {
    command: 'workflows chat publish',
    describe: 'Deploy or replace a workflow chat',
    confirm:
      'This replaces visitor access settings for the chat deployment. Omitted authentication fields reset to defaults, including the password and allowed-email list; avatar and welcome-message behavior follows their option descriptions.',
  },
  deleteWorkflowChatDeployment: {
    command: 'workflows chat unpublish',
    describe: 'Take a workflow’s chat deployment offline',
    confirm:
      'This takes the chat offline and frees its identifier. The workflow itself stays deployed and executable.',
  },
  /**
   * Both write the knowledge base's tag vocabulary, so they sit beside the
   * per-definition `tags update`/`tags delete` rather than deriving onto them.
   */
  bulkSaveKnowledgeTagDefinitions: {
    command: 'knowledge tags save',
    describe: 'Declare the tag definitions a knowledge base needs',
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
    flags: {
      definitions: { json: true, describe: KNOWLEDGE_TAG_DEFINITIONS_HELP },
    },
  },
  deleteKnowledgeTagDefinitions: {
    command: 'knowledge tags cleanup',
    pathArgumentNames: KNOWLEDGE_BASE_PATH_ARGUMENT,
    describe: 'Remove tag definitions no document still uses',
    flags: {
      // The API's own prose names a wire spelling the terminal does not have:
      // there is no `unused=false` to pass, and the flag that does it is
      // `--no-unused`, printed on the very next line of the same help.
      unused: {
        describe:
          'Whether to remove only the tag definitions no document in the knowledge base still carries a value for. Defaults to true. Pass --no-unused to delete every definition on the knowledge base, which also clears its slot on every document and chunk and is not recoverable',
      },
    },
    confirm:
      'This deletes every tag definition no document still uses. Their slots become free for a different field.',
  },
  unzipFile: {
    // `files unzip create` created nothing; the verb is the whole command.
    command: 'files unzip',
    describe: 'Unzip an archive into a new folder beside it',
    confirm: 'This writes every file in the archive into the workspace.',
  },
  unzipProjectFile: {
    command: 'projects files unzip',
    describe: 'Unzip an archive into a new folder beside it in the Project',
    confirm: 'This writes every file in the archive into the Project.',
  },
  /**
   * Configured even though `buildGeneratedCommands` skips it: it only builds
   * operations whose `responseMode` is `json` (runtime/build.ts), so this
   * zip-streaming endpoint has no command today. The entry is not inert — the
   * contract sweeps read it, and `folderPaths` must be marked for encoding
   * here or `folder-path fields` fails.
   */
  bulkDownloadFiles: {
    command: 'files bulk-download',
    describe: 'Download files and folders as a zip archive',
    flags: {
      fileIds: { list: true },
      folderPaths: FOLDER_PATHS_FLAG,
    },
  },
  downloadProjectFileItems: {
    command: 'projects files bulk-download',
    describe: 'Download Project files and folders as a zip archive',
    flags: {
      fileIds: { list: true },
      folderIds: { list: true },
    },
  },
  exportProjectFileSnapshot: {
    command: 'projects files export',
    describe: 'Export a visible Project Markdown snapshot with its embedded assets',
  },
  editFileContent: {
    command: 'files edit',
    describe: 'Apply one exact or anchor-based edit to a text file',
    flags: {
      edit: { describe: FILE_EDIT_HELP },
    },
  },
  updateFileContent: {
    command: 'files set-content',
    describe: 'Replace a file’s contents',
    flags: {
      encoding: { choices: ['utf-8', 'base64'], describe: 'Content encoding' },
    },
  },
  // Both share commands return the share itself as `data`, which the runtime
  // unwraps, so these fields sit at the top level rather than under a wrapper.
  getFileShare: {
    command: 'files share get',
    describe: 'Show a file’s share settings',
    fields: FILE_SHARE_FIELDS,
  },
  getProjectFileShare: {
    command: 'projects files share get',
    describe: 'Show a Project file’s share settings',
    fields: FILE_SHARE_FIELDS,
  },
  // v2 folds share and unshare into one PATCH; `--is-active false` disables it,
  // so there is no separate unshare operation to expose.
  upsertFileShare: {
    command: 'files share set',
    describe: 'Enable or disable sharing for a file',
    flags: {
      allowedEmails: { list: true },
    },
    fields: FILE_SHARE_FIELDS,
  },
  updateProjectFileShare: {
    command: 'projects files share set',
    describe: 'Enable or disable sharing for a Project file',
    flags: {
      allowedEmails: { list: true },
    },
    fields: FILE_SHARE_FIELDS,
  },

  /**
   * None of the four folder lists paginates: the route declares no `cursor` and
   * answers with the whole set. That is deliberate — a folder tree is bounded
   * where it loads — but the terminal said nothing about it, and a caller
   * reading `--limit` on every other `list` had no way to tell whether the
   * answer was the full set or the first page of one.
   */
  listFileFolders: {
    describe: 'List folders',
    aliases: ['ls'],
    flags: {
      parentPath: { ...FOLDER_PATH_INPUT, name: 'parent', describe: 'Direct parent folder path' },
    },
    columns: FOLDER_LIST_COLUMNS,
  },
  listKnowledgeFolders: {
    describe: 'List knowledge folders',
    aliases: ['ls'],
    flags: {
      parentPath: { ...FOLDER_PATH_INPUT, name: 'parent', describe: 'Direct parent folder path' },
    },
    columns: FOLDER_LIST_COLUMNS,
  },
  listTableFolders: {
    describe: 'List table folders',
    aliases: ['ls'],
    flags: {
      parentPath: { ...FOLDER_PATH_INPUT, name: 'parent', describe: 'Direct parent folder path' },
    },
    columns: FOLDER_LIST_COLUMNS,
  },
  listWorkflowFolders: {
    describe: 'List workflow folders',
    aliases: ['ls'],
    flags: {
      parentPath: { ...FOLDER_PATH_INPUT, name: 'parent', describe: 'Direct parent folder path' },
    },
    columns: FOLDER_LIST_COLUMNS,
  },
  createFileFolder: {
    positionals: ['path'],
    flags: { path: FOLDER_PATH_INPUT },
    describe: 'Create a file folder at a path',
  },
  createKnowledgeFolder: {
    positionals: ['path'],
    flags: { path: FOLDER_PATH_INPUT },
    describe: 'Create a knowledge folder at a path',
  },
  createTableFolder: {
    positionals: ['path'],
    flags: { path: FOLDER_PATH_INPUT },
    describe: 'Create a table folder at a path',
  },
  createWorkflowFolder: {
    positionals: ['path'],
    flags: { path: FOLDER_PATH_INPUT },
    describe: 'Create a workflow folder at a path',
  },
  relocateFileFolder: {
    command: 'files folders move',
    aliases: ['mv'],
    positionals: ['path', 'destinationPath'],
    flags: {
      path: FOLDER_PATH_INPUT,
      destinationPath: { ...FOLDER_PATH_INPUT, name: 'destination' },
    },
    describe: 'Rename or move a file folder',
  },
  relocateKnowledgeFolder: {
    command: 'knowledge folders move',
    aliases: ['mv'],
    positionals: ['path', 'destinationPath'],
    flags: {
      path: FOLDER_PATH_INPUT,
      destinationPath: { ...FOLDER_PATH_INPUT, name: 'destination' },
    },
    describe: 'Rename or move a knowledge folder',
  },
  relocateTableFolder: {
    command: 'tables folders move',
    aliases: ['mv'],
    positionals: ['path', 'destinationPath'],
    flags: {
      path: FOLDER_PATH_INPUT,
      destinationPath: { ...FOLDER_PATH_INPUT, name: 'destination' },
    },
    describe: 'Rename or move a table folder',
  },
  relocateWorkflowFolder: {
    command: 'workflows folders move',
    aliases: ['mv'],
    positionals: ['path', 'destinationPath'],
    flags: {
      path: FOLDER_PATH_INPUT,
      destinationPath: { ...FOLDER_PATH_INPUT, name: 'destination' },
    },
    describe: 'Rename or move a workflow folder',
  },
  deleteFileFolder: {
    positionals: ['path'],
    flags: FOLDER_DELETE_FLAGS,
    confirm: 'This archives the file folder and, when recursive, everything inside it.',
  },
  deleteKnowledgeFolder: {
    positionals: ['path'],
    flags: FOLDER_DELETE_FLAGS,
    confirm: 'This archives the knowledge folder and, when recursive, everything inside it.',
  },
  deleteTableFolder: {
    positionals: ['path'],
    flags: FOLDER_DELETE_FLAGS,
    confirm: 'This archives the table folder and, when recursive, everything inside it.',
  },
  deleteWorkflowFolder: {
    positionals: ['path'],
    flags: FOLDER_DELETE_FLAGS,
    confirm: 'This archives the workflow folder and, when recursive, everything inside it.',
  },

  // `/cancel-runs`, `/rows/search`, `/query/count` and the
  // enrichment path all put a verb where the deriver expects a sub-resource, so
  // each became a group holding a lone `create`.
  cancelTableRuns: {
    command: 'tables cancel-runs',
    describe: 'Stop every running column job',
    flags: {
      excludeRowIds: { list: true },
      filter: { json: true, describe: TABLE_FILTER_HELP },
    },
    // `tables dispatches cancel` gates one dispatch; this stops every run on
    // the table at once and was the ungated one of the pair. The message has
    // to hold for `--scope row` too, so it names the scope rather than
    // claiming the whole table every time.
    confirm:
      'This cancels running column jobs — the whole table with --scope all, one row with --scope row.',
  },
  searchTableRows: {
    command: 'tables rows search',
    renamedFrom: ['tables rows find'],
    describe: 'Search cells for a value and return their coordinates',
    flags: {
      // `--q` was the wire field spelled out; the same idea is `--query` on
      // `knowledge search`, and one concept should not have two flag names.
      q: { name: 'query', renamedFrom: ['q'], describe: 'Value to search for' },
      predicate: { name: 'filter', json: true, describe: TABLE_FILTER_HELP },
      sort: { json: true, describe: TABLE_SORT_HELP },
    },
    itemsPath: 'matches',
    columns: [{ header: 'ordinal' }, { header: 'row', path: 'rowId' }, { header: 'column' }],
  },
  queryRowsCount: {
    // `tables count create` counted rows and created nothing. The count is a
    // question about rows, so it belongs beside the other row commands.
    command: 'tables rows count',
    renamedFrom: ['tables count create'],
    describe: 'Count rows matching a filter',
    flags: {
      predicate: {
        name: 'filter',
        renamedFrom: ['predicate'],
        json: true,
        describe: TABLE_FILTER_HELP,
      },
    },
  },
  createTableDispatch: {
    command: 'tables dispatches create',
    renamedFrom: ['tables columns run'],
    describe: 'Start a column or enrichment run',
    flags: {
      groupIds: { list: true },
      rowIds: { list: true },
      excludeRowIds: { list: true },
      filter: { json: true, describe: TABLE_FILTER_HELP },
      // Every other `--limit` in the CLI is a page size typed as a bare
      // integer, so this one — an object naming the unit it caps — answered
      // `--limit 2` with "expected object, received number" and the flag name
      // was the reason anyone typed that. Renamed to say what it caps, and
      // typed as the count it reads as: `rowCap` builds the object the route
      // wants. `--limit` still resolves for an existing script.
      limit: {
        name: 'max-rows',
        renamedFrom: ['limit'],
        rowCap: true,
        describe: DISPATCH_ROW_LIMIT_HELP,
      },
    },
  },
  listTableDispatches: {
    // Column inference drops every object-valued field, so `scope` — the whole
    // point of the row — was invisible, and `limit` appeared or vanished with
    // whether the first row happened to be capped. Declared instead, with the
    // scope broken into the scalars that distinguish a plain dispatch from a
    // filtered or select-all-minus one. `tableId` and `workspaceId` are gone:
    // both are already the command's own arguments. The rest keep the order
    // inference gave them and the scope columns are appended, because
    // `--output text` is positional and a script may be cutting fields.
    columns: [
      { header: 'id' },
      { header: 'status' },
      { header: 'mode' },
      // The cap is `{ type, max } | null`, and only `max` is a value: `type` is
      // a `z.literal('rows')` that says the same thing on every row.
      { header: 'max rows', path: 'limit.max' },
      { header: 'processed', path: 'processedCount' },
      { header: 'manual', path: 'isManualRun', format: 'bool' },
      { header: 'requested', path: 'requestedAt', format: 'timestamp' },
      { header: 'completed', path: 'completedAt', format: 'timestamp' },
      { header: 'canceled', path: 'canceledAt', format: 'timestamp' },
      { header: 'groups', path: 'scope.groupIds', format: 'count' },
      { header: 'rows', path: 'scope.rowIds', format: 'count' },
      { header: 'filtered', path: 'scope.filtered', format: 'bool' },
      { header: 'excluded', path: 'scope.excludeRowIds', format: 'count' },
    ],
  },
  runRowEnrichment: {
    command: 'tables rows enrich',
    describe: 'Run one row’s enrichment group',
  },

  // The handshake behind `sim tables import`. Its halfway states hold storage
  // and a half-sent import is not something to leave reachable, so the steps
  // stay hidden — unlike `get` and `cancel`, which are useful on their own for
  // an import already running.
  createTableImport: { hidden: true },
  createTableImportPartUrls: { hidden: true },
  completeTableImport: { hidden: true },
  // `get` and `cancel` stay, but not the upload token they also accept. It
  // addresses an import mid-transfer, and `sim tables import` never leaves one
  // in that state: the command drives the whole handshake and aborts the
  // session if any part of it fails. An import a CLI caller can still name is
  // an import their API key and workspace already reach, which is the branch
  // `resolveTableImportContext` takes when no token is sent — so the flag adds
  // a credential to type and no import it reaches.
  getTableImport: { flags: TRANSFER_TOKEN_OMITTED },
  cancelTableImport: {
    command: 'tables imports cancel',
    flags: TRANSFER_TOKEN_OMITTED,
    describe: 'Stop a running import',
    // Gated for the reason `tables dispatches cancel` is: the runner commits
    // rows batch by batch and its ownership gate stops it between batches, so
    // there is never a state to resume from. The message has to hold for both
    // modes, and `replace` is the destructive one — it empties the table before
    // its first batch, so a cancelled replace leaves neither the old rows nor
    // the whole file.
    confirm:
      'This stops the import between row batches, so whatever it already wrote stays and nothing resumes it. A replace import empties the table before its first batch, so cancelling one leaves only part of the new file; an append adds its rows again if you import the file a second time.',
  },
  cancelTableExport: {
    command: 'tables exports cancel',
    describe: 'Stop a running export',
    // Not `confirm`-gated: the export only reads the table and writes a file
    // nobody has yet, so cancelling discards nothing `tables exports create`
    // cannot redo.
  },
  tableExportDownload: {
    // GET, but it returns a signed URL rather than a listing.
    command: 'tables exports download',
    describe: 'Get the download URL for a finished export',
  },

  // Documents, not records
  // The payload is the artifact: `sim workflows export <id> > wf.json` has to
  // produce something `sim workflows import` accepts back.
  //
  // Workspace bindings are kept by default, unlike the API's sharing-safe default:
  // a CLI caller reads the export in the workspace it came from, and a table block
  // printed with its tableId cleared sent agents to a second command to learn what
  // the block was bound to. The ids are non-secret and readable by anyone the export
  // route admits; credentials are cleared either way.
  exportWorkflow: {
    describe: 'Print a workflow as a portable JSON document',
    helpText: `
A table, child workflow, knowledge base or other workspace binding prints as its id; a credential
always prints as null. For a copy to share outside this workspace, pass
--no-include-workspace-bindings to clear the bindings too.`,
    flags: {
      includeReferences: {
        boolean: true,
        describe: 'Include non-secret resource identities for mapped import',
      },
      includeWorkspaceBindings: {
        requestDefault: 'true',
        describe:
          'Keep table, knowledge base, document, folder, channel and other workspace bindings. On by default; --no-include-workspace-bindings clears them for a copy to share outside this workspace. Credentials are cleared either way',
      },
    },
    document: true,
  },

  // `tools get` and `tools list` derive cleanly; only the verb needs naming, for
  // the same reason `workflows run` does — `/execute` is not in the action list,
  // so POST would derive `tools execute create`.
  executeTool: {
    command: 'tools execute',
    describe: 'Run one built-in tool and print what it produced',
    flags: {
      // Named `input` to match `workflows run --input`, the only other command
      // that hands arguments to something Sim runs. `@file` and `@-` come from
      // the JSON kind, so a payload too awkward to quote can be piped in.
      input: {
        json: true,
        describe:
          'Tool arguments as JSON, keyed by the parameter ids `sim tools get <toolId>` lists',
      },
      // Spelled `--credential-id`, the derived name, because `knowledge
      // connectors create` already takes the same field under it and the
      // contract holds one flag name per concept.
      credentialId: { describe: 'Credential to authenticate with, required for OAuth tools' },
      timeoutSeconds: { name: 'timeout', describe: 'Seconds to wait before abandoning the call' },
    },
    fields: [
      { path: 'toolId', header: 'Tool' },
      { path: 'status', header: 'Status' },
      // The command's whole purpose. Human formats one-line and clamp it, which
      // is why `--output json` exists; omitting it entirely printed a status and
      // nothing the caller asked for.
      { path: 'output', header: 'Output' },
      { path: 'error.message', header: 'Error' },
    ],
  },

  // The derived names land badly here: `/execute` and `/cancel` are verbs in
  // the path, but neither is in the action list, so POST would derive
  // `workflows execute create` and `workflows cancel create`.
  executeWorkflow: {
    command: 'workflows run',
    describe: 'Run a deployed workflow, or its saved draft',
    flags: {
      async: { boolean: true, describe: 'Queue the run and return immediately' },
      executionTimeoutSeconds: {
        describe:
          "Maximum duration of the run in seconds, capped by the plan's execution timeout. Requires --async or --wait-timeout",
      },
      input: { json: true, describe: 'Trigger input as JSON' },
      // Built from --deployment-version, --draft, --trigger, --sample, --from-block,
      // --source-run, --stop-after, --dry, --allow and --mock by `workflow-run-follow.ts`, so a
      // run is selected one way only.
      run: { omit: true },
      // `workflows runs get` takes the same names (`workflow-run-get.ts` resolves
      // them against the draft graph), which is why both describes name theirs.
      selectedOutputs: {
        name: 'select-output',
        list: true,
        listValues: 'text',
        describe:
          'Return blockName.path values (e.g. agent_1.content), or childWorkflowId.blockName.path for a child workflow (applies to every invocation) — in blockOutputs on a sync run, or from the streamed result with --follow; missing paths are omitted. Not available with --async',
      },
      // SSE, not JSON — the generic client cannot consume it, so the response
      // encoding is chosen by `--follow`, which `workflow-run-follow.ts` adds to
      // this same leaf and renders by hand. These stay omitted because sending
      // them down the generated path would still break it.
      stream: { omit: true },
      includeThinking: { omit: true },
      includeToolCalls: { omit: true },
      // Spelled `--wait-timeout <seconds>` like every other wait, and parsed the
      // same way, by `workflow-run-follow.ts`, which also reads the run back
      // when the server stops waiting.
      waitTimeoutSeconds: { omit: true },
      // Its embedded default lives with the synchronous request in
      // `workflow-run-follow.ts`, because an `--async` run rejects the field.
      includeFileBase64: {
        describe:
          'Inline eligible output files as base64 content. Defaults to true for the installed CLI; Chat defaults to file references and admits requested bytes only for synchronous runs. Rejected when async is true.',
      },
      // Exposed under its domain name: every other flag in the CLI is one, and
      // `--x-run-id` would be the only place the raw HTTP header spelling
      // surfaced. The describe denies idempotency outright because the name
      // reads like an idempotency key and the header is not one: neither reusing
      // a value nor picking a fresh one makes a retry safe.
      'x-run-id': {
        name: 'run-id',
        describe:
          'One-shot identifier for this run; NOT an idempotency key — reusing a claimed value fails with RUN_ID_CONFLICT instead of replaying the first result, and a fresh value starts another run',
      },
      // The call-chain marker Sim writes for itself on a workflow-to-workflow
      // hop. A CLI invocation is always the first hop, so the only thing a flag
      // for it could do is forge a chain the caller was never part of.
      'x-sim-via': { omit: true },
    },
  },
  getWorkflowRun: {
    command: 'workflows runs get',
    pathFlags: WORKFLOW_RUN_SCOPE,
    describe: 'Show run status (requested outputs are included in JSON or YAML output)',
    flags: {
      includeOutput: {
        boolean: true,
        describe: 'Include the final output in JSON or YAML output',
      },
      // The run resource matches recorded block ids only, so block names are
      // resolved against the workflow's blocks before the request is made
      // (`workflow-run-get.ts`) — the flag reads like `workflows run`'s.
      selectedOutputs: {
        name: 'select-output',
        list: true,
        listValues: 'text',
        describe:
          'Include blockName.path or blockId.path values (e.g. agent_1.content) in JSON or YAML output; names resolve against the workflow’s current blocks, and missing paths are omitted',
      },
    },
    fields: [
      { header: 'run', path: 'runId' },
      { header: 'workflow', path: 'workflowId' },
      { header: 'status' },
      { header: 'trigger' },
      { header: 'started', path: 'startedAt', format: 'timestamp' },
      { header: 'ended', path: 'endedAt', format: 'timestamp' },
      { header: 'duration', path: 'durationMs', format: 'duration' },
      { header: 'cost', path: 'cost.total', format: 'cost' },
      { header: 'context', path: 'paused.contextId' },
      { header: 'pause kind', path: 'paused.pauseKind' },
      { header: 'paused at', path: 'paused.pausedAt', format: 'timestamp' },
      { header: 'resume at', path: 'paused.resumeAt', format: 'timestamp' },
      { header: 'blocked on', path: 'paused.blockedOnBlockId' },
      { header: 'pause points', path: 'paused.pausePointCount' },
      { header: 'next', path: 'next' },
      { header: 'next note', path: 'nextNote' },
      { header: 'error', path: 'error.message' },
    ],
  },
  listWorkflowRuns: {
    command: 'workflows runs list',
    pathFlags: WORKFLOW_RUN_SCOPE,
    describe: 'List runs for a workflow',
    columns: [
      { header: 'started', path: 'startedAt', format: 'timestamp' },
      { header: 'status' },
      { header: 'trigger' },
      { header: 'duration', path: 'durationMs', format: 'duration' },
      { header: 'cost', path: 'cost.total', format: 'cost' },
      { header: 'run', path: 'runId' },
    ],
  },
  listPausedRuns: {
    command: 'workflows runs paused',
    describe: 'List runs waiting on human input across the workspace',
    columns: [
      { header: 'paused at', path: 'pausedAt', format: 'timestamp' },
      { header: 'workflow', path: 'workflowName' },
      { header: 'waiting points', path: 'points', format: 'count' },
      { header: 'run', path: 'runId' },
    ],
  },
  cancelWorkflowRun: {
    command: 'workflows runs cancel',
    pathFlags: WORKFLOW_RUN_SCOPE,
    describe: 'Cancel a running workflow run',
    // Not `confirm`-gated: the whole point is to stop something that is
    // already going wrong, and for an ordinary in-flight run `re-run it` is a
    // real recovery. It is NOT one for a run paused for input — cancelling
    // flips the paused row to `cancelled`, and nothing resumes from that
    // status, so the snapshot is kept but `workflows runs resume` can never
    // take it again and starting over repeats every side effect the run
    // already performed. Gating it is a live proposal rather than an
    // oversight; it is left ungated here because `confirm` is all-or-nothing
    // and cancel is the command most likely to be automated.
  },
  resumeWorkflow: {
    command: 'workflows runs resume',
    pathFlags: WORKFLOW_RUN_SCOPE,
    describe: 'Resume a paused run (output is included in JSON or YAML output)',
    flags: {
      contextId: {
        name: 'context',
        describe: 'Pause context ID returned by run status',
      },
      input: {
        json: true,
        describe: 'Resume input as JSON',
      },
    },
    fields: [
      { header: 'run', path: 'runId' },
      { header: 'workflow', path: 'workflowId' },
      { header: 'status' },
      { header: 'status URL', path: 'statusUrl' },
      { header: 'queue position', path: 'queuePosition' },
      { header: 'started', path: 'startedAt', format: 'timestamp' },
      { header: 'ended', path: 'endedAt', format: 'timestamp' },
      { header: 'duration', path: 'durationMs', format: 'duration' },
      { header: 'error', path: 'error.message' },
    ],
  },

  // Not a terminal-shaped operation
  // Multipart upload; `sim knowledge documents upload <id> <path>` needs its
  // own file-reading command rather than a generated flag surface.
  uploadKnowledgeDocument: { hidden: true },
  createKnowledgeDocumentUpload: { hidden: true },
  createKnowledgeDocumentUploadPartUrls: { hidden: true },
  completeKnowledgeDocumentUpload: { hidden: true },
  abortKnowledgeDocumentUpload: { hidden: true },

  // The handshake behind `sim knowledge import`, hidden for the reason the
  // table import steps are; `get` and `cancel` stay without the upload token,
  // which only addresses an import the command never leaves mid-transfer.
  createKnowledgeImport: { hidden: true },
  createKnowledgeImportPartUrls: { hidden: true },
  completeKnowledgeImport: { hidden: true },
  getKnowledgeImport: { flags: TRANSFER_TOKEN_OMITTED },
  cancelKnowledgeImport: {
    command: 'knowledge imports cancel',
    flags: TRANSFER_TOKEN_OMITTED,
    describe: 'Stop a running import',
    // Not `confirm`-gated: the documents already imported stay in the new
    // knowledge base, and nothing that existed before the import is touched.
  },

  // Steps of a transfer, not commands
  // Uploading is a presigned multipart handshake: create the upload, ask for
  // part URLs in batches, PUT each part to storage, then complete with the
  // ETags — and abort if any of it fails. Exposing the steps individually would
  // advertise a protocol whose halfway states leak storage, so `sim files
  // upload` drives the whole sequence and these stay out of the surface.
  createFileUpload: { hidden: true },
  createProjectFileUpload: { hidden: true },
  getProjectFileUpload: { hidden: true },
  abortProjectFileUpload: { hidden: true },
  completeProjectFileUpload: { hidden: true },
  getProjectFileUploadPartUrls: { hidden: true },
  createFileUploadPartUrls: { hidden: true },
  completeFileUpload: { hidden: true },
  abortFileUpload: { hidden: true },
  // Inspecting a session goes with them, for a reason the other steps do not
  // share: it is addressed by a *required* upload token, and `sim files upload`
  // completes the session on success and aborts it on failure, so no session
  // outlives the command and no caller is left holding a token to ask with.
  // Left visible it read as a working command that answered every invocation
  // with `--upload-token is required` and no way to satisfy it.
  getFileUpload: { hidden: true },
}
