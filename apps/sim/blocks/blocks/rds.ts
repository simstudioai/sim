import { getErrorMessage } from '@sim/utils/errors'
import { RDSIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { mapperOperation, withSavedCredential } from '@/blocks/utils'

export const RDSBlock: BlockConfig = {
  type: 'rds',
  hideFromToolbar: true,
  sunset: { status: 'legacy', replacedBy: 'rds_v2' },
  name: 'Amazon RDS',
  description: 'Connect to Amazon RDS via Data API',
  longDescription:
    'Integrate Amazon RDS Aurora Serverless into the workflow using the Data API. Can query, insert, update, delete, and execute raw SQL without managing database connections.',
  docsLink: 'https://docs.sim.ai/integrations/rds',
  category: 'tools',
  integrationType: IntegrationType.Databases,
  bgColor: 'linear-gradient(45deg, #2E27AD 0%, #527FFF 100%)',
  iconColor: '#527FFF',
  icon: RDSIcon,
  canvasPresentation: {
    defaultTitle: 'Amazon RDS',
    sentences: {
      byOperation: {
        query: [
          { text: 'Run SELECT query', field: 'query', core: true },
          { text: 'on', field: 'database' },
        ],
        insert: [
          { text: 'Insert', field: 'data', core: true },
          { text: 'into', field: 'table', core: true },
        ],
        update: [
          { text: 'Update rows in', field: 'table', core: true },
          { text: ', where', field: 'conditions' },
          { text: ', setting', field: 'data' },
        ],
        delete: [
          { text: 'Delete rows from', field: 'table', core: true },
          { text: ', where', field: 'conditions' },
        ],
        execute: [
          { text: 'Execute raw SQL', field: 'query', core: true },
          { text: 'on', field: 'database' },
        ],
        introspect: [
          { text: 'Read the schema of', field: 'database', core: true },
          { text: ', under', field: 'schema' },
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
        { label: 'Query (SELECT)', id: 'query' },
        { label: 'Insert Data', id: 'insert' },
        { label: 'Update Data', id: 'update' },
        { label: 'Delete Data', id: 'delete' },
        { label: 'Execute Raw SQL', id: 'execute' },
        { label: 'Introspect Schema', id: 'introspect' },
      ],
      value: () => 'query',
    },
    {
      id: 'region',
      title: 'AWS Region',
      type: 'short-input',
      placeholder: 'us-east-1',
      required: true,
    },
    {
      id: 'accessKeyId',
      title: 'AWS Access Key ID',
      type: 'short-input',
      placeholder: 'AKIA...',
      password: true,
      required: true,
    },
    {
      id: 'secretAccessKey',
      title: 'AWS Secret Access Key',
      type: 'short-input',
      placeholder: 'Your secret access key',
      password: true,
      required: true,
    },
    {
      id: 'resourceArn',
      title: 'Resource ARN',
      type: 'short-input',
      placeholder: 'arn:aws:rds:us-east-1:123456789:cluster:my-cluster',
      required: true,
    },
    {
      id: 'secretArn',
      title: 'Secret ARN',
      type: 'short-input',
      placeholder: 'arn:aws:secretsmanager:us-east-1:123456789:secret:my-secret',
      required: true,
    },
    {
      id: 'database',
      title: 'Database Name',
      type: 'short-input',
      placeholder: 'your_database',
      required: false,
    },
    // Table field for insert/update/delete operations
    {
      id: 'table',
      title: 'Table Name',
      type: 'short-input',
      placeholder: 'users',
      condition: { field: 'operation', value: 'insert' },
      required: true,
    },
    {
      id: 'table',
      title: 'Table Name',
      type: 'short-input',
      placeholder: 'users',
      condition: { field: 'operation', value: 'update' },
      required: true,
    },
    {
      id: 'table',
      title: 'Table Name',
      type: 'short-input',
      placeholder: 'users',
      condition: { field: 'operation', value: 'delete' },
      required: true,
    },
    // SQL Query field
    {
      id: 'query',
      title: 'SQL Query',
      type: 'code',
      placeholder: 'SELECT * FROM users WHERE active = true',
      condition: { field: 'operation', value: 'query' },
      required: true,
    },
    {
      id: 'query',
      title: 'SQL Query',
      type: 'code',
      placeholder: 'SELECT * FROM table_name',
      condition: { field: 'operation', value: 'execute' },
      required: true,
    },
    // Data for insert operations
    {
      id: 'data',
      title: 'Data (JSON)',
      canvasNoun: 'a row',
      type: 'code',
      placeholder: '{\n  "name": "John Doe",\n  "email": "john@example.com",\n  "active": true\n}',
      condition: { field: 'operation', value: 'insert' },
      required: true,
    },
    // Set clause for updates
    {
      id: 'data',
      title: 'Update Data (JSON)',
      type: 'code',
      placeholder: '{\n  "name": "Jane Doe",\n  "email": "jane@example.com"\n}',
      condition: { field: 'operation', value: 'update' },
      required: true,
    },
    // Conditions for update/delete (parameterized for SQL injection prevention)
    {
      id: 'conditions',
      title: 'Conditions (JSON)',
      type: 'code',
      placeholder: '{\n  "id": 1\n}',
      condition: { field: 'operation', value: 'update' },
      required: true,
    },
    {
      id: 'conditions',
      title: 'Conditions (JSON)',
      type: 'code',
      placeholder: '{\n  "id": 1\n}',
      condition: { field: 'operation', value: 'delete' },
      required: true,
    },
    {
      id: 'parameters',
      title: 'Query Parameters (JSON)',
      type: 'code',
      placeholder: '{\n  "status": "active",\n  "id": 5\n}',
      condition: { field: 'operation', value: ['query', 'execute'] },
      mode: 'advanced',
    },
    {
      id: 'schema',
      title: 'Schema Name',
      type: 'short-input',
      placeholder: 'public (PostgreSQL) or database name (MySQL)',
      condition: { field: 'operation', value: 'introspect' },
      required: false,
    },
    {
      id: 'engine',
      title: 'Database Engine',
      type: 'dropdown',
      options: [
        { label: 'Auto-detect', id: '' },
        { label: 'Aurora PostgreSQL', id: 'aurora-postgresql' },
        { label: 'Aurora MySQL', id: 'aurora-mysql' },
      ],
      condition: { field: 'operation', value: 'introspect' },
      value: () => '',
    },
  ],
  tools: {
    access: [
      'rds_query',
      'rds_insert',
      'rds_update',
      'rds_delete',
      'rds_execute',
      'rds_introspect',
    ],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'query':
            return 'rds_query'
          case 'insert':
            return 'rds_insert'
          case 'update':
            return 'rds_update'
          case 'delete':
            return 'rds_delete'
          case 'execute':
            return 'rds_execute'
          case 'introspect':
            return 'rds_introspect'
          default:
            throw new Error(`Invalid RDS operation: ${params.operation}`)
        }
      },
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        const { data, conditions, schema, engine, parameters, ...rest } = params

        // Parse JSON fields
        const parseJson = (value: unknown, fieldName: string) => {
          if (!value) return undefined
          if (typeof value === 'object') return value
          if (typeof value === 'string' && value.trim()) {
            try {
              return JSON.parse(value)
            } catch (parseError) {
              const errorMsg = getErrorMessage(parseError, 'Unknown JSON error')
              throw new Error(`Invalid JSON in ${fieldName}: ${errorMsg}`)
            }
          }
          return undefined
        }

        const parsedData = parseJson(data, 'data')
        const parsedConditions = parseJson(conditions, 'conditions')

        // Build connection config
        const connectionConfig = {
          region: rest.region,
          accessKeyId: rest.accessKeyId,
          secretAccessKey: rest.secretAccessKey,
          resourceArn: rest.resourceArn,
          secretArn: rest.secretArn,
          database: rest.database,
        }

        // Build params object
        const result: Record<string, unknown> = { ...connectionConfig }

        if (rest.table) result.table = rest.table
        if (rest.query) result.query = rest.query
        if (parsedConditions !== undefined) result.conditions = parsedConditions
        if (parsedData !== undefined) result.data = parsedData
        if (schema) result.schema = schema
        if (engine) result.engine = engine
        if (operation === 'query' || operation === 'execute') {
          const parsedParameters = parseJson(parameters, 'parameters')
          if (parsedParameters !== undefined) result.parameters = parsedParameters
        }

        return result
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Database operation to perform' },
    region: { type: 'string', description: 'AWS region' },
    accessKeyId: { type: 'string', description: 'AWS access key ID' },
    secretAccessKey: { type: 'string', description: 'AWS secret access key' },
    resourceArn: { type: 'string', description: 'Aurora DB cluster ARN' },
    secretArn: { type: 'string', description: 'Secrets Manager secret ARN' },
    database: { type: 'string', description: 'Database name' },
    table: { type: 'string', description: 'Table name' },
    query: { type: 'string', description: 'SQL query to execute' },
    data: { type: 'json', description: 'Data for insert/update operations' },
    parameters: {
      type: 'json',
      description: 'Values for :name placeholders in query/execute SQL',
    },
    conditions: { type: 'json', description: 'Conditions for update/delete (e.g., {"id": 1})' },
    schema: { type: 'string', description: 'Schema to introspect (for introspect operation)' },
    engine: {
      type: 'string',
      description: 'Database engine (aurora-postgresql or aurora-mysql, auto-detected if not set)',
    },
  },
  outputs: {
    message: {
      type: 'string',
      description: 'Success or error message describing the operation outcome',
    },
    rows: {
      type: 'array',
      description: 'Array of rows returned from the query',
    },
    rowCount: {
      type: 'number',
      description: 'Number of rows returned by a query, or affected by a write',
    },
    generatedFields: {
      type: 'array',
      description:
        'Values generated by an insert or execute, such as auto-increment IDs (Aurora MySQL only)',
    },
    engine: {
      type: 'string',
      description: 'Detected database engine type (for introspect operation)',
    },
    tables: {
      type: 'array',
      description:
        'Array of table schemas with columns, keys, and indexes (for introspect operation)',
    },
    schemas: {
      type: 'array',
      description: 'List of available schemas in the database (for introspect operation)',
    },
  },
}

export const RDSBlockMeta = {
  tags: ['cloud'],
  url: 'https://aws.amazon.com/rds',
  templates: [
    {
      icon: RDSIcon,
      title: 'RDS daily metrics digest',
      prompt:
        'Build a scheduled workflow that runs an aggregate SQL query against my Amazon RDS database each morning, summarizes the key numbers with an agent, and posts the digest to Slack.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'reporting'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: RDSIcon,
      title: 'RDS natural-language query agent',
      prompt:
        'Create an agent that introspects my Amazon RDS schema, turns plain-English questions into SQL, runs the query through the Data API, and returns the results in a readable answer.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'analysis'],
    },
    {
      icon: RDSIcon,
      title: 'RDS lead capture',
      prompt:
        'Build a workflow triggered by a form submission that validates the payload and inserts a new lead row into my Amazon RDS database, then confirms the write back to the submitter.',
      modules: ['agent', 'workflows'],
      category: 'operations',
      tags: ['automation', 'forms'],
    },
    {
      icon: RDSIcon,
      title: 'RDS to spreadsheet export',
      prompt:
        'Create a scheduled workflow that queries Amazon RDS for the latest records, writes the rows into a Sim table, and keeps a running export the operations team can review.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['reporting', 'sync'],
    },
    {
      icon: RDSIcon,
      title: 'RDS record updater from Slack',
      prompt:
        'Build a workflow that reads update requests posted in a Slack channel, parses the target record and fields with an agent, and runs the matching UPDATE against Amazon RDS with the conditions applied.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'automation'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: RDSIcon,
      title: 'RDS row-change alerter',
      prompt:
        'Create a scheduled workflow that queries Amazon RDS for rows matching a watch condition, compares them to the previous run stored in a table, and posts a Slack alert when a tracked record changes.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'monitoring'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: RDSIcon,
      title: 'RDS + BigQuery analytics mirror',
      prompt:
        'Build a scheduled workflow that queries analytical tables from Amazon RDS, loads the rows into BigQuery for downstream BI, and writes a sync log to a table.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['analysis', 'sync'],
      alsoIntegrations: ['google_bigquery'],
    },
  ],
  skills: [
    {
      name: 'run-readonly-query',
      description:
        'Run a parameterized SELECT against Amazon RDS via the Data API and return the rows.',
      content:
        '# Run Read-only Query\n\nQuery an RDS database through the Data API to answer a question.\n\n## Steps\n1. Write a SELECT statement that returns only the columns needed.\n2. Use parameters for any user-supplied values instead of string concatenation.\n3. Execute the statement and collect the result rows.\n\n## Output\nThe returned rows in a readable table plus a row count. If the result is large, summarize and note that it was limited.',
    },
    {
      name: 'lookup-record',
      description:
        'Fetch a specific record from Amazon RDS by an identifier and return its fields.',
      content:
        '# Lookup Record\n\nRetrieve one row from an RDS table by a key.\n\n## Steps\n1. Identify the table and the unique identifier (id, email, order number).\n2. Run a parameterized SELECT filtered by that identifier.\n3. Return the matching row, or report that no record was found.\n\n## Output\nThe record fields if found, or a clear "not found" result. Do not invent field values.',
    },
    {
      name: 'insert-record',
      description:
        'Insert a new row into an Amazon RDS table from provided field values via the Data API.',
      content:
        '# Insert Record\n\nWrite a new record into an RDS table through the Data API.\n\n## Steps\n1. Identify the target table and map the input values to its columns as key-value pairs.\n2. Run the insert operation with that data object.\n3. To load several rows, repeat the insert for each item, or use the Execute Raw SQL operation with a multi-row INSERT statement.\n\n## Output\nConfirm the table written to and how many rows were inserted. Flag any items skipped for missing required fields.',
    },
  ],
} as const satisfies BlockMeta

export const RDSV2Block: BlockConfig = {
  ...RDSBlock,
  type: 'rds_v2',
  authMode: AuthMode.OAuth,
  hideFromToolbar: false,
  sunset: undefined,
  ...withSavedCredential(RDSBlock, {
    id: 'credential',
    type: 'oauth-input',
    serviceId: 'aws',
    title: 'AWS Credential',
  }),
}
