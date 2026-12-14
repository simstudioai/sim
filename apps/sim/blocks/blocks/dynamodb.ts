import { toError } from '@sim/utils/errors'
import { DynamoDBIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  blockFlagOrToolArg,
  isToolCall,
  mapperOperation,
  toolCallArg,
  withSavedCredential,
} from '@/blocks/utils'

export const DynamoDBBlock: BlockConfig = {
  type: 'dynamodb',
  hideFromToolbar: true,
  sunset: { status: 'legacy', replacedBy: 'dynamodb_v2' },
  name: 'Amazon DynamoDB',
  description: 'Get, put, query, scan, update, and delete items in Amazon DynamoDB tables',
  authMode: AuthMode.ApiKey,
  longDescription:
    'Supports Get, Put, Query, Scan, Update, Delete, and Introspect operations on DynamoDB tables.',
  docsLink: 'https://docs.sim.ai/integrations/dynamodb',
  category: 'tools',
  integrationType: IntegrationType.Databases,
  bgColor: 'linear-gradient(45deg, #2E27AD 0%, #527FFF 100%)',
  iconColor: '#527FFF',
  icon: DynamoDBIcon,
  canvasPresentation: {
    defaultTitle: 'Amazon DynamoDB',
    sentences: {
      byOperation: {
        get: [
          { text: 'Get item', field: 'getKey', core: true },
          { text: 'from', field: 'tableName', core: true },
        ],
        put: [
          { text: 'Put', field: 'item', core: true },
          { text: 'into', field: 'tableName', core: true },
          { text: ', if', field: 'putConditionExpression' },
        ],
        query: [
          { text: 'Query items from', field: 'tableName', core: true },
          { text: ', keyed on', field: 'keyConditionExpression' },
          { text: ', over index', field: 'indexName' },
        ],
        scan: [
          { text: 'Scan every item in', field: 'tableName', core: true },
          { text: ', where', field: 'scanFilterExpression' },
          { text: ', up to', field: 'scanLimit', after: 'items' },
        ],
        update: [
          { text: 'Update item', field: 'updateKey', core: true },
          { text: 'in', field: 'tableName', core: true },
          { text: ', setting', field: 'updateExpression' },
        ],
        delete: [
          { text: 'Delete item', field: 'deleteKey', core: true },
          { text: 'from', field: 'tableName', core: true },
          { text: ', if', field: 'deleteConditionExpression' },
        ],
        introspect: [
          {
            text: 'Read the schema of',
            field: 'introspectTableName',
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
        { label: 'Get Item', id: 'get' },
        { label: 'Put Item', id: 'put' },
        { label: 'Query', id: 'query' },
        { label: 'Scan', id: 'scan' },
        { label: 'Update Item', id: 'update' },
        { label: 'Delete Item', id: 'delete' },
        { label: 'Introspect', id: 'introspect' },
      ],
      value: () => 'get',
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
      id: 'tableName',
      title: 'Table Name',
      type: 'short-input',
      placeholder: 'my-table',
      required: true,
      condition: {
        field: 'operation',
        value: 'introspect',
        not: true,
      },
    },
    {
      id: 'introspectTableName',
      title: 'Table Name (Optional)',
      type: 'short-input',
      placeholder: 'Leave empty to list all tables',
      required: false,
      condition: { field: 'operation', value: 'introspect' },
    },
    {
      id: 'getKey',
      title: 'Key (JSON)',
      type: 'code',
      placeholder: '{\n  "pk": "user#123"\n}',
      condition: { field: 'operation', value: 'get' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate a DynamoDB primary key JSON object based on the user's description.
The key should include partition key and optionally sort key.
Examples:
- {"pk": "user#123"} - Simple partition key
- {"pk": "order#456", "sk": "2024-01-15"} - Partition key with sort key

Return ONLY valid JSON - no explanations, no markdown code blocks.`,
        placeholder: 'Describe the item key...',
        generationType: 'json-object',
      },
    },
    {
      id: 'updateKey',
      title: 'Key (JSON)',
      type: 'code',
      placeholder: '{\n  "pk": "user#123"\n}',
      condition: { field: 'operation', value: 'update' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate a DynamoDB primary key JSON object based on the user's description.
The key should include partition key and optionally sort key.
Examples:
- {"pk": "user#123"} - Simple partition key
- {"pk": "order#456", "sk": "2024-01-15"} - Partition key with sort key

Return ONLY valid JSON - no explanations, no markdown code blocks.`,
        placeholder: 'Describe the item key...',
        generationType: 'json-object',
      },
    },
    {
      id: 'deleteKey',
      title: 'Key (JSON)',
      type: 'code',
      placeholder: '{\n  "pk": "user#123"\n}',
      condition: { field: 'operation', value: 'delete' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate a DynamoDB primary key JSON object based on the user's description.
The key should include partition key and optionally sort key.
Examples:
- {"pk": "user#123"} - Simple partition key
- {"pk": "order#456", "sk": "2024-01-15"} - Partition key with sort key

Return ONLY valid JSON - no explanations, no markdown code blocks.`,
        placeholder: 'Describe the item key...',
        generationType: 'json-object',
      },
    },
    {
      id: 'consistentRead',
      title: 'Consistent Read',
      type: 'dropdown',
      options: [
        { label: 'Eventually Consistent', id: 'false' },
        { label: 'Strongly Consistent', id: 'true' },
      ],
      value: () => 'false',
      condition: { field: 'operation', value: 'get' },
      mode: 'advanced',
    },
    {
      id: 'item',
      title: 'Item (JSON)',
      type: 'code',
      placeholder:
        '{\n  "pk": "user#123",\n  "name": "John Doe",\n  "email": "john@example.com"\n}',
      condition: { field: 'operation', value: 'put' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate a DynamoDB item JSON object based on the user's description.
The item must include the primary key and any additional attributes.
Use appropriate data types for values (strings, numbers, booleans, lists, maps).

Return ONLY valid JSON - no explanations, no markdown code blocks.`,
        placeholder: 'Describe the item you want to store...',
        generationType: 'json-object',
      },
    },
    {
      id: 'keyConditionExpression',
      title: 'Key Condition Expression',
      type: 'short-input',
      placeholder: 'pk = :pk',
      condition: { field: 'operation', value: 'query' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate a DynamoDB key condition expression based on the user's description.
The expression must reference the partition key and optionally the sort key.
Use :placeholders for values and #names for reserved words.
Examples:
- "pk = :pk" - Match partition key
- "pk = :pk AND sk BETWEEN :start AND :end" - Range query on sort key
- "pk = :pk AND begins_with(sk, :prefix)" - Prefix match on sort key

Return ONLY the expression - no explanations.`,
        placeholder: 'Describe the key condition...',
      },
    },
    {
      id: 'updateExpression',
      title: 'Update Expression',
      type: 'short-input',
      placeholder: 'SET #name = :name',
      condition: { field: 'operation', value: 'update' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate a DynamoDB update expression based on the user's description.
Use SET, REMOVE, ADD, or DELETE clauses.
Use :placeholders for values and #names for attribute names.
Examples:
- "SET #name = :name, #age = :age" - Update multiple attributes
- "SET #count = #count + :increment" - Increment a counter
- "REMOVE #oldAttribute" - Remove an attribute

Return ONLY the expression - no explanations.`,
        placeholder: 'Describe what updates to make...',
      },
    },
    {
      id: 'queryFilterExpression',
      title: 'Filter Expression',
      type: 'short-input',
      placeholder: 'attribute_exists(email)',
      condition: { field: 'operation', value: 'query' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a DynamoDB filter expression based on the user's description.
Filter expressions are applied after the query but before results are returned.
Use comparison operators, functions like attribute_exists(), contains(), begins_with().
Examples:
- "attribute_exists(email)" - Items with email attribute
- "#status = :active AND #age > :minAge" - Multiple conditions
- "contains(#tags, :tag)" - Contains a value in a list

Return ONLY the expression - no explanations.`,
        placeholder: 'Describe how to filter results...',
      },
    },
    {
      id: 'scanFilterExpression',
      title: 'Filter Expression',
      type: 'short-input',
      placeholder: 'attribute_exists(email)',
      condition: { field: 'operation', value: 'scan' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a DynamoDB filter expression based on the user's description.
Filter expressions are applied after the scan but before results are returned.
Use comparison operators, functions like attribute_exists(), contains(), begins_with().
Examples:
- "attribute_exists(email)" - Items with email attribute
- "#status = :active AND #age > :minAge" - Multiple conditions
- "contains(#tags, :tag)" - Contains a value in a list

Return ONLY the expression - no explanations.`,
        placeholder: 'Describe how to filter results...',
      },
    },
    {
      id: 'projectionExpression',
      title: 'Projection Expression',
      type: 'short-input',
      placeholder: 'pk, #name, email',
      condition: { field: 'operation', value: 'scan' },
    },
    {
      id: 'queryExpressionAttributeNames',
      title: 'Expression Attribute Names (JSON)',
      type: 'code',
      placeholder: '{\n  "#name": "name"\n}',
      condition: { field: 'operation', value: 'query' },
      wandConfig: {
        enabled: true,
        prompt: `Generate DynamoDB expression attribute names JSON based on the user's description.
Map placeholder names (starting with #) to actual attribute names.
Required when using reserved words or for clarity.
Example: {"#name": "name", "#status": "status"}

Return ONLY valid JSON - no explanations, no markdown code blocks.`,
        placeholder: 'Describe the attribute name mappings...',
        generationType: 'json-object',
      },
    },
    {
      id: 'scanExpressionAttributeNames',
      title: 'Expression Attribute Names (JSON)',
      type: 'code',
      placeholder: '{\n  "#name": "name"\n}',
      condition: { field: 'operation', value: 'scan' },
      wandConfig: {
        enabled: true,
        prompt: `Generate DynamoDB expression attribute names JSON based on the user's description.
Map placeholder names (starting with #) to actual attribute names.
Required when using reserved words or for clarity.
Example: {"#name": "name", "#status": "status"}

Return ONLY valid JSON - no explanations, no markdown code blocks.`,
        placeholder: 'Describe the attribute name mappings...',
        generationType: 'json-object',
      },
    },
    {
      id: 'updateExpressionAttributeNames',
      title: 'Expression Attribute Names (JSON)',
      type: 'code',
      placeholder: '{\n  "#name": "name"\n}',
      condition: { field: 'operation', value: 'update' },
      wandConfig: {
        enabled: true,
        prompt: `Generate DynamoDB expression attribute names JSON based on the user's description.
Map placeholder names (starting with #) to actual attribute names.
Required when using reserved words or for clarity.
Example: {"#name": "name", "#status": "status"}

Return ONLY valid JSON - no explanations, no markdown code blocks.`,
        placeholder: 'Describe the attribute name mappings...',
        generationType: 'json-object',
      },
    },
    {
      id: 'putExpressionAttributeNames',
      title: 'Expression Attribute Names (JSON)',
      type: 'code',
      placeholder: '{\n  "#name": "name"\n}',
      condition: { field: 'operation', value: 'put' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate DynamoDB expression attribute names JSON based on the user's description.
Map placeholder names (starting with #) to actual attribute names used in the condition expression.
Example: {"#name": "name", "#status": "status"}

Return ONLY valid JSON - no explanations, no markdown code blocks.`,
        placeholder: 'Describe the attribute name mappings...',
        generationType: 'json-object',
      },
    },
    {
      id: 'deleteExpressionAttributeNames',
      title: 'Expression Attribute Names (JSON)',
      type: 'code',
      placeholder: '{\n  "#status": "status"\n}',
      condition: { field: 'operation', value: 'delete' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate DynamoDB expression attribute names JSON based on the user's description.
Map placeholder names (starting with #) to actual attribute names used in the condition expression.
Example: {"#status": "status"}

Return ONLY valid JSON - no explanations, no markdown code blocks.`,
        placeholder: 'Describe the attribute name mappings...',
        generationType: 'json-object',
      },
    },
    {
      id: 'queryExpressionAttributeValues',
      title: 'Expression Attribute Values (JSON)',
      type: 'code',
      placeholder: '{\n  ":pk": "user#123",\n  ":name": "Jane"\n}',
      condition: { field: 'operation', value: 'query' },
      wandConfig: {
        enabled: true,
        prompt: `Generate DynamoDB expression attribute values JSON based on the user's description.
Map placeholder values (starting with :) to actual values.
Example: {":pk": "user#123", ":status": "active", ":minAge": 18}

Return ONLY valid JSON - no explanations, no markdown code blocks.`,
        placeholder: 'Describe the attribute values...',
        generationType: 'json-object',
      },
    },
    {
      id: 'scanExpressionAttributeValues',
      title: 'Expression Attribute Values (JSON)',
      type: 'code',
      placeholder: '{\n  ":status": "active"\n}',
      condition: { field: 'operation', value: 'scan' },
      wandConfig: {
        enabled: true,
        prompt: `Generate DynamoDB expression attribute values JSON based on the user's description.
Map placeholder values (starting with :) to actual values.
Example: {":status": "active", ":minAge": 18}

Return ONLY valid JSON - no explanations, no markdown code blocks.`,
        placeholder: 'Describe the attribute values...',
        generationType: 'json-object',
      },
    },
    {
      id: 'updateExpressionAttributeValues',
      title: 'Expression Attribute Values (JSON)',
      type: 'code',
      placeholder: '{\n  ":name": "Jane Doe"\n}',
      condition: { field: 'operation', value: 'update' },
      wandConfig: {
        enabled: true,
        prompt: `Generate DynamoDB expression attribute values JSON based on the user's description.
Map placeholder values (starting with :) to actual values.
Example: {":name": "Jane Doe", ":count": 1}

Return ONLY valid JSON - no explanations, no markdown code blocks.`,
        placeholder: 'Describe the attribute values...',
        generationType: 'json-object',
      },
    },
    {
      id: 'putExpressionAttributeValues',
      title: 'Expression Attribute Values (JSON)',
      type: 'code',
      placeholder: '{\n  ":expected": "value"\n}',
      condition: { field: 'operation', value: 'put' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate DynamoDB expression attribute values JSON based on the user's description.
Map placeholder values (starting with :) to actual values used in the condition expression.
Example: {":expectedVersion": 3}

Return ONLY valid JSON - no explanations, no markdown code blocks.`,
        placeholder: 'Describe the attribute values...',
        generationType: 'json-object',
      },
    },
    {
      id: 'deleteExpressionAttributeValues',
      title: 'Expression Attribute Values (JSON)',
      type: 'code',
      placeholder: '{\n  ":status": "active"\n}',
      condition: { field: 'operation', value: 'delete' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate DynamoDB expression attribute values JSON based on the user's description.
Map placeholder values (starting with :) to actual values used in the condition expression.
Example: {":status": "active", ":version": 3}

Return ONLY valid JSON - no explanations, no markdown code blocks.`,
        placeholder: 'Describe the attribute values...',
        generationType: 'json-object',
      },
    },
    {
      id: 'indexName',
      title: 'Index Name',
      type: 'short-input',
      placeholder: 'GSI1',
      condition: { field: 'operation', value: 'query' },
      mode: 'advanced',
    },
    {
      id: 'queryLimit',
      title: 'Limit',
      type: 'short-input',
      placeholder: '100',
      condition: { field: 'operation', value: 'query' },
      mode: 'advanced',
    },
    {
      id: 'scanLimit',
      title: 'Limit',
      type: 'short-input',
      placeholder: '100',
      condition: { field: 'operation', value: 'scan' },
      mode: 'advanced',
    },
    {
      id: 'putConditionExpression',
      title: 'Condition Expression',
      type: 'short-input',
      placeholder: 'attribute_not_exists(pk)',
      condition: { field: 'operation', value: 'put' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate a DynamoDB condition expression based on the user's description.
Condition expressions prevent the operation if the condition is not met.
Examples:
- "attribute_not_exists(pk)" - Prevent overwriting an existing item
- "#version = :expectedVersion" - Optimistic locking

Return ONLY the expression - no explanations.`,
        placeholder: 'Describe the condition that must be true...',
      },
    },
    {
      id: 'updateConditionExpression',
      title: 'Condition Expression',
      type: 'short-input',
      placeholder: 'attribute_exists(pk)',
      condition: { field: 'operation', value: 'update' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate a DynamoDB condition expression based on the user's description.
Condition expressions prevent the operation if the condition is not met.
Examples:
- "attribute_exists(pk)" - Item must exist
- "attribute_not_exists(pk)" - Item must not exist (for inserts)
- "#version = :expectedVersion" - Optimistic locking

Return ONLY the expression - no explanations.`,
        placeholder: 'Describe the condition that must be true...',
      },
    },
    {
      id: 'deleteConditionExpression',
      title: 'Condition Expression',
      type: 'short-input',
      placeholder: 'attribute_exists(pk)',
      condition: { field: 'operation', value: 'delete' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate a DynamoDB condition expression based on the user's description.
Condition expressions prevent the operation if the condition is not met.
Examples:
- "attribute_exists(pk)" - Item must exist
- "#status = :deletable" - Only delete if status matches

Return ONLY the expression - no explanations.`,
        placeholder: 'Describe the condition that must be true...',
      },
    },
    {
      id: 'queryExclusiveStartKey',
      title: 'Exclusive Start Key (JSON)',
      type: 'code',
      placeholder: '{\n  "pk": "user#123"\n}',
      condition: { field: 'operation', value: 'query' },
      mode: 'advanced',
    },
    {
      id: 'scanExclusiveStartKey',
      title: 'Exclusive Start Key (JSON)',
      type: 'code',
      placeholder: '{\n  "pk": "user#123"\n}',
      condition: { field: 'operation', value: 'scan' },
      mode: 'advanced',
    },
    {
      id: 'scanIndexForward',
      title: 'Sort Order',
      type: 'dropdown',
      options: [
        { label: 'Ascending (default)', id: 'true' },
        { label: 'Descending', id: 'false' },
      ],
      value: () => 'true',
      condition: { field: 'operation', value: 'query' },
      mode: 'advanced',
    },
    {
      id: 'getProjectionExpression',
      title: 'Projection Expression',
      type: 'short-input',
      placeholder: 'pk, #name, email',
      condition: { field: 'operation', value: 'get' },
      mode: 'advanced',
    },
    {
      id: 'getExpressionAttributeNames',
      title: 'Expression Attribute Names (JSON)',
      type: 'code',
      placeholder: '{\n  "#name": "name"\n}',
      condition: { field: 'operation', value: 'get' },
      mode: 'advanced',
    },
    {
      id: 'queryProjectionExpression',
      title: 'Projection Expression',
      type: 'short-input',
      placeholder: 'pk, sk, #name',
      condition: { field: 'operation', value: 'query' },
      mode: 'advanced',
    },
    {
      id: 'queryConsistentRead',
      title: 'Consistent Read',
      type: 'dropdown',
      options: [
        { label: 'Eventually Consistent', id: 'false' },
        { label: 'Strongly Consistent', id: 'true' },
      ],
      value: () => 'false',
      condition: { field: 'operation', value: 'query' },
      mode: 'advanced',
    },
    {
      id: 'scanIndexName',
      title: 'Index Name',
      type: 'short-input',
      placeholder: 'GSI1',
      condition: { field: 'operation', value: 'scan' },
      mode: 'advanced',
    },
    {
      id: 'scanConsistentRead',
      title: 'Consistent Read',
      type: 'dropdown',
      options: [
        { label: 'Eventually Consistent', id: 'false' },
        { label: 'Strongly Consistent', id: 'true' },
      ],
      value: () => 'false',
      condition: { field: 'operation', value: 'scan' },
      mode: 'advanced',
    },
    {
      id: 'scanSegment',
      title: 'Segment',
      type: 'short-input',
      placeholder: '0',
      condition: { field: 'operation', value: 'scan' },
      mode: 'advanced',
    },
    {
      id: 'scanTotalSegments',
      title: 'Total Segments',
      type: 'short-input',
      placeholder: '4',
      condition: { field: 'operation', value: 'scan' },
      mode: 'advanced',
    },
    {
      id: 'putReturnValues',
      title: 'Return Values',
      type: 'dropdown',
      options: [
        { label: 'None (default)', id: 'NONE' },
        { label: 'Replaced item (ALL_OLD)', id: 'ALL_OLD' },
      ],
      value: () => 'NONE',
      condition: { field: 'operation', value: 'put' },
      mode: 'advanced',
    },
    {
      id: 'updateReturnValues',
      title: 'Return Values',
      type: 'dropdown',
      options: [
        { label: 'All new attributes (default)', id: 'ALL_NEW' },
        { label: 'Updated new attributes', id: 'UPDATED_NEW' },
        { label: 'All old attributes', id: 'ALL_OLD' },
        { label: 'Updated old attributes', id: 'UPDATED_OLD' },
        { label: 'None', id: 'NONE' },
      ],
      value: () => 'ALL_NEW',
      condition: { field: 'operation', value: 'update' },
      mode: 'advanced',
    },
    {
      id: 'deleteReturnValues',
      title: 'Return Values',
      type: 'dropdown',
      options: [
        { label: 'None (default)', id: 'NONE' },
        { label: 'Deleted item (ALL_OLD)', id: 'ALL_OLD' },
      ],
      value: () => 'NONE',
      condition: { field: 'operation', value: 'delete' },
      mode: 'advanced',
    },
  ],
  tools: {
    access: [
      'dynamodb_get',
      'dynamodb_put',
      'dynamodb_query',
      'dynamodb_scan',
      'dynamodb_update',
      'dynamodb_delete',
      'dynamodb_introspect',
    ],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'get':
            return 'dynamodb_get'
          case 'put':
            return 'dynamodb_put'
          case 'query':
            return 'dynamodb_query'
          case 'scan':
            return 'dynamodb_scan'
          case 'update':
            return 'dynamodb_update'
          case 'delete':
            return 'dynamodb_delete'
          case 'introspect':
            return 'dynamodb_introspect'
          default:
            throw new Error(`Invalid DynamoDB operation: ${params.operation}`)
        }
      },
      params: (params, context) => {
        const parseJson = (value: unknown, fieldName: string) => {
          if (!value) return undefined
          if (typeof value === 'object') return value
          if (typeof value === 'string' && value.trim()) {
            try {
              return JSON.parse(value)
            } catch (parseError) {
              throw new Error(`Invalid JSON in ${fieldName}: ${toError(parseError).message}`)
            }
          }
          return undefined
        }

        /**
         * A put or delete's return-values choice. The canvas sends only `ALL_OLD`, as before; a
         * tool call sends the row's choice (`NONE` included), or the model's when it is blank.
         */
        const writeReturnValues = (field: unknown) => {
          const value = blockFieldOrToolArg(context, field, params.returnValues)
          if (value === 'ALL_OLD') return 'ALL_OLD'
          return isToolCall(context) ? value : undefined
        }

        const consistentRead = (field: unknown) =>
          blockFlagOrToolArg(context, field, params.consistentRead)

        const op = mapperOperation(params, context)
        const result: Record<string, unknown> = {
          region: params.region,
          accessKeyId: params.accessKeyId,
          secretAccessKey: params.secretAccessKey,
        }

        // Table name (introspect uses introspectTableName, all others use tableName).
        // Legacy blocks stored both operations under 'tableName'; fall back to tableName
        // for introspect if introspectTableName is not present (migration grace period).
        if (op === 'introspect') {
          const tbl = params.introspectTableName || params.tableName
          if (tbl) result.tableName = tbl
        } else {
          result.tableName = params.tableName
        }

        // Operation-specific params — map unique subBlock IDs back to tool param names.
        // Where a fallback to the legacy migrated ID is present (e.g. params.getKey as
        // fallback for update/delete), it covers blocks saved before the subblock rename
        // whose migration entry routed the shared old ID to the query/get slot.
        if (op === 'get') {
          const key = parseJson(params.getKey, 'key')
          if (key !== undefined) result.key = key
          if (params.consistentRead === 'true' || params.consistentRead === true) {
            result.consistentRead = true
          }
          result.projectionExpression =
            params.getProjectionExpression ||
            toolCallArg(context, params.projectionExpression) ||
            undefined
          const getNames = parseJson(params.getExpressionAttributeNames, 'expressionAttributeNames')
          if (getNames !== undefined) result.expressionAttributeNames = getNames
        }

        if (op === 'put') {
          const item = parseJson(params.item, 'item')
          if (item !== undefined) result.item = item
          // conditionExpression: fall back to updateConditionExpression (legacy migration target)
          const condExpr = params.putConditionExpression || params.updateConditionExpression
          if (condExpr) result.conditionExpression = condExpr
          // expressionAttributeNames: fall back to queryExpressionAttributeNames (legacy migration target)
          const names = parseJson(
            params.putExpressionAttributeNames || params.queryExpressionAttributeNames,
            'expressionAttributeNames'
          )
          if (names !== undefined) result.expressionAttributeNames = names
          // expressionAttributeValues: fall back to queryExpressionAttributeValues (legacy migration target)
          const values = parseJson(
            params.putExpressionAttributeValues || params.queryExpressionAttributeValues,
            'expressionAttributeValues'
          )
          if (values !== undefined) result.expressionAttributeValues = values
          const returnValues = writeReturnValues(params.putReturnValues)
          if (returnValues !== undefined) result.returnValues = returnValues
        }

        if (op === 'query') {
          if (params.keyConditionExpression)
            result.keyConditionExpression = params.keyConditionExpression
          if (params.queryFilterExpression) result.filterExpression = params.queryFilterExpression
          const names = parseJson(params.queryExpressionAttributeNames, 'expressionAttributeNames')
          if (names !== undefined) result.expressionAttributeNames = names
          const values = parseJson(
            params.queryExpressionAttributeValues,
            'expressionAttributeValues'
          )
          if (values !== undefined) result.expressionAttributeValues = values
          result.indexName = params.indexName || undefined
          if (params.queryLimit) result.limit = Number.parseInt(String(params.queryLimit), 10)
          const esk = parseJson(params.queryExclusiveStartKey, 'exclusiveStartKey')
          if (esk !== undefined) result.exclusiveStartKey = esk
          result.scanIndexForward =
            params.scanIndexForward === 'false' || params.scanIndexForward === false
              ? false
              : undefined
          result.projectionExpression =
            params.queryProjectionExpression ||
            toolCallArg(context, params.projectionExpression) ||
            undefined
          result.consistentRead = consistentRead(params.queryConsistentRead)
        }

        if (op === 'scan') {
          // filterExpression: fall back to queryFilterExpression (legacy migration target for 'filterExpression')
          const filterExpr = params.scanFilterExpression || params.queryFilterExpression
          if (filterExpr) result.filterExpression = filterExpr
          if (params.projectionExpression) result.projectionExpression = params.projectionExpression
          // expressionAttributeNames: fall back to queryExpressionAttributeNames (legacy migration target)
          const names = parseJson(
            params.scanExpressionAttributeNames || params.queryExpressionAttributeNames,
            'expressionAttributeNames'
          )
          if (names !== undefined) result.expressionAttributeNames = names
          // expressionAttributeValues: fall back to queryExpressionAttributeValues (legacy migration target)
          const values = parseJson(
            params.scanExpressionAttributeValues || params.queryExpressionAttributeValues,
            'expressionAttributeValues'
          )
          if (values !== undefined) result.expressionAttributeValues = values
          // limit: fall back to queryLimit (legacy migration target for 'limit')
          const lim = params.scanLimit || params.queryLimit
          if (lim) result.limit = Number.parseInt(String(lim), 10)
          const esk = parseJson(params.scanExclusiveStartKey, 'exclusiveStartKey')
          if (esk !== undefined) result.exclusiveStartKey = esk
          result.indexName =
            params.scanIndexName || toolCallArg(context, params.indexName) || undefined
          result.consistentRead = consistentRead(params.scanConsistentRead)
          if (
            params.scanSegment !== undefined &&
            params.scanSegment !== null &&
            params.scanSegment !== ''
          ) {
            result.segment = Number.parseInt(String(params.scanSegment), 10)
          }
          if (params.scanTotalSegments) {
            result.totalSegments = Number.parseInt(String(params.scanTotalSegments), 10)
          }
        }

        if (op === 'update') {
          // key: fall back to getKey (legacy migration target for shared 'key' subblock)
          const key = parseJson(params.updateKey || params.getKey, 'key')
          if (key !== undefined) result.key = key
          if (params.updateExpression) result.updateExpression = params.updateExpression
          // expressionAttributeNames: fall back to queryExpressionAttributeNames (legacy migration target)
          const names = parseJson(
            params.updateExpressionAttributeNames || params.queryExpressionAttributeNames,
            'expressionAttributeNames'
          )
          if (names !== undefined) result.expressionAttributeNames = names
          // expressionAttributeValues: fall back to queryExpressionAttributeValues (legacy migration target)
          const values = parseJson(
            params.updateExpressionAttributeValues || params.queryExpressionAttributeValues,
            'expressionAttributeValues'
          )
          if (values !== undefined) result.expressionAttributeValues = values
          if (params.updateConditionExpression)
            result.conditionExpression = params.updateConditionExpression
          const returnValues = blockFieldOrToolArg(
            context,
            params.updateReturnValues,
            params.returnValues
          )
          if (returnValues) result.returnValues = returnValues
        }

        if (op === 'delete') {
          // key: fall back to getKey (legacy migration target for shared 'key' subblock)
          const key = parseJson(params.deleteKey || params.getKey, 'key')
          if (key !== undefined) result.key = key
          // conditionExpression: fall back to updateConditionExpression (legacy migration target for shared 'conditionExpression' subblock)
          const deleteCondExpr =
            params.deleteConditionExpression || params.updateConditionExpression
          if (deleteCondExpr) result.conditionExpression = deleteCondExpr
          // expressionAttributeNames: fall back to queryExpressionAttributeNames (legacy migration target)
          const names = parseJson(
            params.deleteExpressionAttributeNames || params.queryExpressionAttributeNames,
            'expressionAttributeNames'
          )
          if (names !== undefined) result.expressionAttributeNames = names
          // expressionAttributeValues: fall back to queryExpressionAttributeValues (legacy migration target)
          const values = parseJson(
            params.deleteExpressionAttributeValues || params.queryExpressionAttributeValues,
            'expressionAttributeValues'
          )
          if (values !== undefined) result.expressionAttributeValues = values
          const returnValues = writeReturnValues(params.deleteReturnValues)
          if (returnValues !== undefined) result.returnValues = returnValues
        }

        return result
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'DynamoDB operation to perform' },
    region: { type: 'string', description: 'AWS region' },
    accessKeyId: { type: 'string', description: 'AWS access key ID' },
    secretAccessKey: { type: 'string', description: 'AWS secret access key' },
    tableName: { type: 'string', description: 'DynamoDB table name' },
    introspectTableName: {
      type: 'string',
      description: 'Optional table name for introspect operation',
    },
    getKey: { type: 'json', description: 'Primary key for get operation' },
    updateKey: { type: 'json', description: 'Primary key for update operation' },
    deleteKey: { type: 'json', description: 'Primary key for delete operation' },
    item: { type: 'json', description: 'Item to put into the table' },
    keyConditionExpression: { type: 'string', description: 'Key condition for query operations' },
    updateExpression: { type: 'string', description: 'Update expression for update operations' },
    queryFilterExpression: { type: 'string', description: 'Filter expression for query' },
    scanFilterExpression: { type: 'string', description: 'Filter expression for scan' },
    projectionExpression: { type: 'string', description: 'Attributes to retrieve in scan' },
    queryExpressionAttributeNames: {
      type: 'json',
      description: 'Attribute name mappings for query',
    },
    scanExpressionAttributeNames: { type: 'json', description: 'Attribute name mappings for scan' },
    updateExpressionAttributeNames: {
      type: 'json',
      description: 'Attribute name mappings for update',
    },
    putExpressionAttributeNames: { type: 'json', description: 'Attribute name mappings for put' },
    deleteExpressionAttributeNames: {
      type: 'json',
      description: 'Attribute name mappings for delete',
    },
    queryExpressionAttributeValues: {
      type: 'json',
      description: 'Expression attribute values for query',
    },
    scanExpressionAttributeValues: {
      type: 'json',
      description: 'Expression attribute values for scan',
    },
    updateExpressionAttributeValues: {
      type: 'json',
      description: 'Expression attribute values for update',
    },
    putExpressionAttributeValues: {
      type: 'json',
      description: 'Expression attribute values for put',
    },
    deleteExpressionAttributeValues: {
      type: 'json',
      description: 'Expression attribute values for delete',
    },
    indexName: { type: 'string', description: 'Secondary index name for query' },
    queryLimit: { type: 'number', description: 'Maximum items to return for query' },
    scanLimit: { type: 'number', description: 'Maximum items to return for scan' },
    putConditionExpression: { type: 'string', description: 'Condition for put operation' },
    updateConditionExpression: { type: 'string', description: 'Condition for update operation' },
    deleteConditionExpression: { type: 'string', description: 'Condition for delete operation' },
    consistentRead: { type: 'string', description: 'Use strongly consistent read' },
    queryExclusiveStartKey: { type: 'json', description: 'Pagination token for query' },
    scanExclusiveStartKey: { type: 'json', description: 'Pagination token for scan' },
    scanIndexForward: {
      type: 'string',
      description: 'Sort order for query: true for ascending, false for descending',
    },
    getProjectionExpression: { type: 'string', description: 'Attributes to retrieve in get' },
    getExpressionAttributeNames: {
      type: 'json',
      description: 'Attribute name mappings for get projection',
    },
    queryProjectionExpression: { type: 'string', description: 'Attributes to retrieve in query' },
    queryConsistentRead: { type: 'string', description: 'Use strongly consistent read for query' },
    scanIndexName: { type: 'string', description: 'Secondary index name for scan' },
    scanConsistentRead: { type: 'string', description: 'Use strongly consistent read for scan' },
    scanSegment: { type: 'number', description: 'Parallel scan segment number' },
    scanTotalSegments: { type: 'number', description: 'Parallel scan total segment count' },
    putReturnValues: { type: 'string', description: 'Return values for put (NONE or ALL_OLD)' },
    updateReturnValues: {
      type: 'string',
      description: 'Return values for update (ALL_NEW, UPDATED_NEW, ALL_OLD, UPDATED_OLD, NONE)',
    },
    deleteReturnValues: {
      type: 'string',
      description: 'Return values for delete (NONE or ALL_OLD)',
    },
  },
  outputs: {
    message: {
      type: 'string',
      description: 'Success or error message describing the operation outcome',
    },
    item: {
      type: 'json',
      description: 'Single item returned from get or update operation',
    },
    items: {
      type: 'array',
      description: 'Array of items returned from query or scan',
    },
    count: {
      type: 'number',
      description: 'Number of items returned',
    },
    scannedCount: {
      type: 'number',
      description: 'Number of items evaluated by query/scan before the filter expression',
    },
    attributes: {
      type: 'json',
      description: 'Replaced (put) or deleted (delete) item when Return Values is ALL_OLD',
    },
    lastEvaluatedKey: {
      type: 'json',
      description:
        'Pagination token from query/scan — pass as exclusiveStartKey to fetch the next page',
    },
    tables: {
      type: 'array',
      description: 'List of table names from introspect operation',
    },
    tableDetails: {
      type: 'json',
      description: 'Detailed schema information for a specific table from introspect operation',
    },
  },
}

export const DynamoDBBlockMeta = {
  tags: ['cloud', 'data-analytics'],
  url: 'https://aws.amazon.com/dynamodb',
  templates: [
    {
      icon: DynamoDBIcon,
      title: 'DynamoDB hot-partition watcher',
      prompt:
        'Build a scheduled workflow that pulls DynamoDB CloudWatch metrics, identifies hot partitions and throttled requests, and writes the report to a Slack channel with mitigation suggestions.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'monitoring'],
      alsoIntegrations: ['cloudwatch', 'slack'],
    },
    {
      icon: DynamoDBIcon,
      title: 'DynamoDB TTL backfill',
      prompt:
        'Create a workflow that scans a DynamoDB table for items missing the TTL attribute, computes the correct TTL based on creation time, and updates in batches with throttling.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'automation'],
    },
    {
      icon: DynamoDBIcon,
      title: 'DynamoDB to S3 archive',
      prompt:
        'Build a scheduled workflow that exports DynamoDB items older than the retention horizon to S3 with Parquet partitioning and removes the rows from the table, writing the archive manifest.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['devops', 'sync'],
      alsoIntegrations: ['s3'],
    },
    {
      icon: DynamoDBIcon,
      title: 'DynamoDB change publisher',
      prompt:
        'Create a scheduled workflow that scans a DynamoDB table for items changed since the last run, transforms each into a typed event, and publishes it to an SQS queue for downstream processing.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'automation'],
      alsoIntegrations: ['sqs'],
    },
    {
      icon: DynamoDBIcon,
      title: 'DynamoDB capacity recommender',
      prompt:
        'Build a scheduled weekly workflow that analyzes DynamoDB capacity consumption, recommends switches between provisioned and on-demand per table, and writes the savings projection to a finance review file.',
      modules: ['scheduled', 'agent', 'files', 'workflows'],
      category: 'operations',
      tags: ['finance', 'devops'],
    },
    {
      icon: DynamoDBIcon,
      title: 'DynamoDB GSI health audit',
      prompt:
        'Create a scheduled workflow that scans DynamoDB GSIs for skew, low projection efficiency, and unused indexes, and writes a remediation plan to engineering Slack.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'analysis'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: DynamoDBIcon,
      title: 'DynamoDB + Athena unified analytics',
      prompt:
        'Create a workflow that exports DynamoDB tables nightly into Athena-queryable Parquet, registers the schema, and writes a sample query for analyst use.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['analysis', 'sync'],
      alsoIntegrations: ['athena'],
    },
  ],
  skills: [
    {
      name: 'lookup-item-by-key',
      description:
        'Get a single DynamoDB item by its primary key and return the requested attributes.',
      content:
        '# Lookup Item by Key\n\nRetrieve one record from a DynamoDB table by its key.\n\n## Steps\n1. Identify the table and the partition key (and sort key if the table uses one).\n2. Get the item by its key.\n3. Return the requested attributes, or report that no item exists for that key.\n\n## Output\nThe item attributes if found, or a clear "not found" result. Do not fabricate values for missing attributes.',
    },
    {
      name: 'query-table-records',
      description:
        'Query a DynamoDB table or index by partition key with optional filters and return the matching items.',
      content:
        '# Query Table Records\n\nFetch a set of related items from DynamoDB using a query.\n\n## Steps\n1. Determine the table or secondary index and the partition key value to query.\n2. Add a sort-key condition or filter expression if needed to narrow results.\n3. Run the query and collect the items, paginating if there are more.\n\n## Output\nThe matching items and a count. Note if results were truncated by a limit or pagination boundary.',
    },
    {
      name: 'upsert-item',
      description: 'Create or update a DynamoDB item, setting attributes from provided values.',
      content:
        '# Upsert Item\n\nWrite a record into a DynamoDB table.\n\n## Steps\n1. Build the item with its primary key and the attributes to set.\n2. Put the item, or use an update expression to modify only specific attributes.\n3. Confirm the write succeeded.\n\n## Output\nConfirm the item key written and which attributes were set or updated.',
    },
  ],
} as const satisfies BlockMeta

export const DynamoDBV2Block: BlockConfig = {
  ...DynamoDBBlock,
  type: 'dynamodb_v2',
  authMode: AuthMode.OAuth,
  hideFromToolbar: false,
  sunset: undefined,
  ...withSavedCredential(DynamoDBBlock, {
    id: 'credential',
    type: 'oauth-input',
    serviceId: 'aws',
    title: 'AWS Credential',
  }),
}
