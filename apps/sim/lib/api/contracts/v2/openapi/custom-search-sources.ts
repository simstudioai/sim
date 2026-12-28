import {
  v2CallCustomSearchSourceToolContract,
  v2CreateCustomSearchSourceContract,
  v2DeleteCustomSearchSourceContract,
  v2DeleteCustomSearchSourceSetupContract,
  v2DescribeCustomSearchSourceToolsContract,
  v2DisableCustomSearchSourceContract,
  v2EnableCustomSearchSourceContract,
  v2GetCustomSearchSourceContract,
  v2GetCustomSearchSourceSetupContract,
  v2InspectCustomSearchSourceContract,
  v2ListCustomSearchSourcesContract,
  v2RefreshCustomSearchSourceToolsContract,
  v2SaveCustomSearchSourceSetupContract,
  v2TryCustomSearchSourceSetupContract,
  v2UpdateCustomSearchSourceContract,
  v2UpdateCustomSearchSourceToolsContract,
} from '@/lib/api/contracts/v2/custom-search-sources'
import {
  documentedSchema,
  RATE_LIMIT_HEADERS,
  RESOURCE_CONFLICT_ERRORS,
  RESOURCE_ERRORS,
  WORKSPACE_API_KEY_DENIED,
} from '@/lib/api/contracts/v2/openapi/shared'
import {
  v2ListSearchIntegrationsContract,
  v2UpdateSearchIntegrationContract,
} from '@/lib/api/contracts/v2/search-integrations'
import { defineOpenApiRoute } from '@/lib/api/openapi/types'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import {
  customSourceOperations,
  customSourceSearchOperations,
} from '@/ee/sim-search/application/custom-source-operations'

/** Setting up live Search: the built-in integrations, and MCP servers added as sources. */
export const customSearchSourceOpenApiRoutes = [
  defineOpenApiRoute(
    v2ListSearchIntegrationsContract,
    {
      applicationOperation: knowledgeOperations.listSearchIntegrations,
      operationId: 'listSearchIntegrations',
      summary: 'List Search integrations',
      description: `List the built-in integrations an organization can search live, with how each is set. Any member can read them. Indexed sources are listed by List Search sources. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'Built-in Search integrations and their settings.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2ListSearchIntegrationsContract.params,
        'ListSearchIntegrationsParams',
        'List Search integrations parameters',
        'What the operation applies to.'
      ),
      query: v2ListSearchIntegrationsContract.query,
      response: documentedSchema(
        v2ListSearchIntegrationsContract.response.schema,
        'ListSearchIntegrationsResponse',
        'List Search integrations response',
        'Built-in Search integrations and their settings.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2UpdateSearchIntegrationContract,
    {
      applicationOperation: knowledgeOperations.approveSearchIntegration,
      operationId: 'updateSearchIntegration',
      summary: 'Update Search integration',
      description: `Turn a built-in integration on or off for Search, and choose how people search it. Turning one on lets people connect their own accounts; it connects nobody. Requires organization Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The integration after the change.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2UpdateSearchIntegrationContract.params,
        'UpdateSearchIntegrationParams',
        'Update Search integration parameters',
        'What the operation applies to.'
      ),
      query: v2UpdateSearchIntegrationContract.query,
      body: documentedSchema(
        v2UpdateSearchIntegrationContract.body,
        'UpdateSearchIntegrationBody',
        'Update Search integration input',
        'Input of the operation.'
      ),
      response: documentedSchema(
        v2UpdateSearchIntegrationContract.response.schema,
        'UpdateSearchIntegrationResponse',
        'Update Search integration response',
        'The integration after the change.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListCustomSearchSourcesContract,
    {
      applicationOperation: customSourceOperations.list,
      operationId: 'listCustomSearchSources',
      summary: 'List custom Search sources',
      description: `List the MCP servers added as Search sources, with the caller’s own account on each. Admins see every source; other members see those that are on or that they still have an account with. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'Custom Search sources the caller can see.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2ListCustomSearchSourcesContract.params,
        'ListCustomSearchSourcesParams',
        'List custom Search sources parameters',
        'What the operation applies to.'
      ),
      query: v2ListCustomSearchSourcesContract.query,
      response: documentedSchema(
        v2ListCustomSearchSourcesContract.response.schema,
        'ListCustomSearchSourcesResponse',
        'List custom Search sources response',
        'Custom Search sources the caller can see.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2InspectCustomSearchSourceContract,
    {
      applicationOperation: customSourceOperations.inspect,
      operationId: 'inspectCustomSearchSource',
      summary: 'Inspect custom Search source',
      description: `Check an MCP server address and find the service people sign in with, before adding it. Saves nothing. Confirm the sign-in service belongs to the server before creating the source. Requires organization Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'The address and sign-in service found.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2InspectCustomSearchSourceContract.params,
        'InspectCustomSearchSourceParams',
        'Inspect custom Search source parameters',
        'What the operation applies to.'
      ),
      query: v2InspectCustomSearchSourceContract.query,
      body: documentedSchema(
        v2InspectCustomSearchSourceContract.body,
        'InspectCustomSearchSourceBody',
        'Inspect custom Search source input',
        'Input of the operation.'
      ),
      response: documentedSchema(
        v2InspectCustomSearchSourceContract.response.schema,
        'InspectCustomSearchSourceResponse',
        'Inspect custom Search source response',
        'The address and sign-in service found.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2CreateCustomSearchSourceContract,
    {
      applicationOperation: customSourceOperations.create,
      operationId: 'createCustomSearchSource',
      summary: 'Create custom Search source',
      description: `Add an MCP server as a Search source. It stays off: connect your own account in the browser at \`webUrl\`, mark its tools, save a search setup, then enable it. Requires organization Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The source that was added.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2CreateCustomSearchSourceContract.params,
        'CreateCustomSearchSourceParams',
        'Create custom Search source parameters',
        'What the operation applies to.'
      ),
      query: v2CreateCustomSearchSourceContract.query,
      body: documentedSchema(
        v2CreateCustomSearchSourceContract.body,
        'CreateCustomSearchSourceBody',
        'Create custom Search source input',
        'Input of the operation.'
      ),
      response: documentedSchema(
        v2CreateCustomSearchSourceContract.response.schema,
        'CreateCustomSearchSourceResponse',
        'Create custom Search source response',
        'The source that was added.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetCustomSearchSourceContract,
    {
      applicationOperation: customSourceOperations.get,
      operationId: 'getCustomSearchSource',
      summary: 'Get custom Search source',
      description: `Read how a custom source connects and how each of its tools is marked. Header values and client secrets are never returned. Requires organization Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: { description: 'The source’s connection and tools.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2GetCustomSearchSourceContract.params,
        'GetCustomSearchSourceParams',
        'Get custom Search source parameters',
        'What the operation applies to.'
      ),
      query: v2GetCustomSearchSourceContract.query,
      response: documentedSchema(
        v2GetCustomSearchSourceContract.response.schema,
        'GetCustomSearchSourceResponse',
        'Get custom Search source response',
        'The source’s connection and tools.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2UpdateCustomSearchSourceContract,
    {
      applicationOperation: customSourceOperations.update,
      operationId: 'updateCustomSearchSource',
      summary: 'Update custom Search source',
      description: `Change the connection of a custom source. Omitted fields remain unchanged. Any change besides the name ends everyone’s connections. Moving to another server also clears its marked tools and search setup. Requires organization Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The result of the change.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2UpdateCustomSearchSourceContract.params,
        'UpdateCustomSearchSourceParams',
        'Update custom Search source parameters',
        'What the operation applies to.'
      ),
      query: v2UpdateCustomSearchSourceContract.query,
      body: documentedSchema(
        v2UpdateCustomSearchSourceContract.body,
        'UpdateCustomSearchSourceBody',
        'Update custom Search source input',
        'Input of the operation.'
      ),
      response: documentedSchema(
        v2UpdateCustomSearchSourceContract.response.schema,
        'UpdateCustomSearchSourceResponse',
        'Update custom Search source response',
        'The result of the change.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2DeleteCustomSearchSourceContract,
    {
      applicationOperation: customSourceOperations.remove,
      operationId: 'deleteCustomSearchSource',
      summary: 'Delete custom Search source',
      description: `Permanently remove a custom source and its search setup. People lose access at once, and their connections are ended asynchronously. Requires organization Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The source that was removed.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2DeleteCustomSearchSourceContract.params,
        'DeleteCustomSearchSourceParams',
        'Delete custom Search source parameters',
        'What the operation applies to.'
      ),
      query: v2DeleteCustomSearchSourceContract.query,
      response: documentedSchema(
        v2DeleteCustomSearchSourceContract.response.schema,
        'DeleteCustomSearchSourceResponse',
        'Delete custom Search source response',
        'The source that was removed.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2EnableCustomSearchSourceContract,
    {
      applicationOperation: customSourceOperations.setOn,
      operationId: 'enableCustomSearchSource',
      summary: 'Enable custom Search source',
      description: `Let people in the organization connect to and use a custom source. At least one tool must be marked first. Requires organization Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The source’s status.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2EnableCustomSearchSourceContract.params,
        'EnableCustomSearchSourceParams',
        'Enable custom Search source parameters',
        'What the operation applies to.'
      ),
      query: v2EnableCustomSearchSourceContract.query,
      response: documentedSchema(
        v2EnableCustomSearchSourceContract.response.schema,
        'EnableCustomSearchSourceResponse',
        'Enable custom Search source response',
        'The source’s status.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2DisableCustomSearchSourceContract,
    {
      applicationOperation: customSourceOperations.setOn,
      operationId: 'disableCustomSearchSource',
      summary: 'Disable custom Search source',
      description: `Stop everyone from using a custom source. Its settings and connections are kept. Requires organization Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The source’s status.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2DisableCustomSearchSourceContract.params,
        'DisableCustomSearchSourceParams',
        'Disable custom Search source parameters',
        'What the operation applies to.'
      ),
      query: v2DisableCustomSearchSourceContract.query,
      response: documentedSchema(
        v2DisableCustomSearchSourceContract.response.schema,
        'DisableCustomSearchSourceResponse',
        'Disable custom Search source response',
        'The source’s status.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2DescribeCustomSearchSourceToolsContract,
    {
      applicationOperation: customSourceSearchOperations.describeTools,
      operationId: 'describeCustomSearchSourceTools',
      summary: 'Describe custom Search source tools',
      description: `List the read tools a search setup can use, or the full inputs of the ones named. Uses the caller’s own account, connected in the browser. Get custom Search source lists every tool with its mark. Requires organization Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: { description: 'The read tools, or the ones named.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2DescribeCustomSearchSourceToolsContract.params,
        'DescribeCustomSearchSourceToolsParams',
        'Describe custom Search source tools parameters',
        'What the operation applies to.'
      ),
      query: v2DescribeCustomSearchSourceToolsContract.query,
      body: documentedSchema(
        v2DescribeCustomSearchSourceToolsContract.body,
        'DescribeCustomSearchSourceToolsBody',
        'Describe custom Search source tools input',
        'Input of the operation.'
      ),
      response: documentedSchema(
        v2DescribeCustomSearchSourceToolsContract.response.schema,
        'DescribeCustomSearchSourceToolsResponse',
        'Describe custom Search source tools response',
        'The read tools, or the ones named.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2RefreshCustomSearchSourceToolsContract,
    {
      applicationOperation: customSourceOperations.refreshTools,
      operationId: 'refreshCustomSearchSourceTools',
      summary: 'Refresh custom Search source tools',
      description: `Ask the server for its tools again with the caller’s own account, connected in the browser. A new tool stays off until it is marked. Requires organization Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'Confirmation that the tools were listed.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2RefreshCustomSearchSourceToolsContract.params,
        'RefreshCustomSearchSourceToolsParams',
        'Refresh custom Search source tools parameters',
        'What the operation applies to.'
      ),
      query: v2RefreshCustomSearchSourceToolsContract.query,
      response: documentedSchema(
        v2RefreshCustomSearchSourceToolsContract.response.schema,
        'RefreshCustomSearchSourceToolsResponse',
        'Refresh custom Search source tools response',
        'Confirmation that the tools were listed.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2UpdateCustomSearchSourceToolsContract,
    {
      applicationOperation: customSourceOperations.sortTools,
      operationId: 'updateCustomSearchSourceTools',
      summary: 'Update custom Search source tools',
      description: `Mark tools as read or write, or turn them off for everyone. Tools left out keep their mark. Only read tools can be used by Search. Requires organization Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'How many tools changed.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2UpdateCustomSearchSourceToolsContract.params,
        'UpdateCustomSearchSourceToolsParams',
        'Update custom Search source tools parameters',
        'What the operation applies to.'
      ),
      query: v2UpdateCustomSearchSourceToolsContract.query,
      body: documentedSchema(
        v2UpdateCustomSearchSourceToolsContract.body,
        'UpdateCustomSearchSourceToolsBody',
        'Update custom Search source tools input',
        'Input of the operation.'
      ),
      response: documentedSchema(
        v2UpdateCustomSearchSourceToolsContract.response.schema,
        'UpdateCustomSearchSourceToolsResponse',
        'Update custom Search source tools response',
        'How many tools changed.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2CallCustomSearchSourceToolContract,
    {
      applicationOperation: customSourceSearchOperations.callTool,
      operationId: 'callCustomSearchSourceTool',
      summary: 'Call custom Search source tool',
      description: `Call one tool marked as read, to see what the source really returns before writing a search setup. Write tools are refused. Uses the caller’s own account, connected in the browser. Requires organization Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: { description: 'The tool’s response.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2CallCustomSearchSourceToolContract.params,
        'CallCustomSearchSourceToolParams',
        'Call custom Search source tool parameters',
        'What the operation applies to.'
      ),
      query: v2CallCustomSearchSourceToolContract.query,
      body: documentedSchema(
        v2CallCustomSearchSourceToolContract.body,
        'CallCustomSearchSourceToolBody',
        'Call custom Search source tool input',
        'Input of the operation.'
      ),
      response: documentedSchema(
        v2CallCustomSearchSourceToolContract.response.schema,
        'CallCustomSearchSourceToolResponse',
        'Call custom Search source tool response',
        'The tool’s response.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetCustomSearchSourceSetupContract,
    {
      applicationOperation: customSourceSearchOperations.read,
      operationId: 'getCustomSearchSourceSetup',
      summary: 'Get custom Search source setup',
      description: `Read how Search uses a custom source, whether it still works, and any setup Sim already knows for the server. Requires organization Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'The saved search setup and its state.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2GetCustomSearchSourceSetupContract.params,
        'GetCustomSearchSourceSetupParams',
        'Get custom Search source setup parameters',
        'What the operation applies to.'
      ),
      query: v2GetCustomSearchSourceSetupContract.query,
      response: documentedSchema(
        v2GetCustomSearchSourceSetupContract.response.schema,
        'GetCustomSearchSourceSetupResponse',
        'Get custom Search source setup response',
        'The saved search setup and its state.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2TryCustomSearchSourceSetupContract,
    {
      applicationOperation: customSourceSearchOperations.try,
      operationId: 'tryCustomSearchSourceSetup',
      summary: 'Try custom Search source setup',
      description: `Run a search setup from end to end without saving it, and see the results people would get. Omit the setup to try the saved one. Uses the caller’s own account, connected in the browser. Requires organization Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'What each search, list and read returned.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2TryCustomSearchSourceSetupContract.params,
        'TryCustomSearchSourceSetupParams',
        'Try custom Search source setup parameters',
        'What the operation applies to.'
      ),
      query: v2TryCustomSearchSourceSetupContract.query,
      body: documentedSchema(
        v2TryCustomSearchSourceSetupContract.body,
        'TryCustomSearchSourceSetupBody',
        'Try custom Search source setup input',
        'Input of the operation.'
      ),
      response: documentedSchema(
        v2TryCustomSearchSourceSetupContract.response.schema,
        'TryCustomSearchSourceSetupResponse',
        'Try custom Search source setup response',
        'What each search, list and read returned.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2SaveCustomSearchSourceSetupContract,
    {
      applicationOperation: customSourceSearchOperations.save,
      operationId: 'saveCustomSearchSourceSetup',
      summary: 'Save custom Search source setup',
      description: `Try a search setup on the caller’s own account and save it only if it works. When it does not, the response has \`saved\` false and says why. Replaces the saved setup. Requires organization Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: {
        description: 'Whether the setup was saved, and what it did.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2SaveCustomSearchSourceSetupContract.params,
        'SaveCustomSearchSourceSetupParams',
        'Save custom Search source setup parameters',
        'What the operation applies to.'
      ),
      query: v2SaveCustomSearchSourceSetupContract.query,
      body: documentedSchema(
        v2SaveCustomSearchSourceSetupContract.body,
        'SaveCustomSearchSourceSetupBody',
        'Save custom Search source setup input',
        'Input of the operation.'
      ),
      response: documentedSchema(
        v2SaveCustomSearchSourceSetupContract.response.schema,
        'SaveCustomSearchSourceSetupResponse',
        'Save custom Search source setup response',
        'Whether the setup was saved, and what it did.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2DeleteCustomSearchSourceSetupContract,
    {
      applicationOperation: customSourceSearchOperations.remove,
      operationId: 'deleteCustomSearchSourceSetup',
      summary: 'Delete custom Search source setup',
      description: `Remove the search setup, so Search no longer uses the source. The source stays on and Assistant can still use its tools. Requires organization Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: {
        description: 'Confirmation that the setup was removed.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2DeleteCustomSearchSourceSetupContract.params,
        'DeleteCustomSearchSourceSetupParams',
        'Delete custom Search source setup parameters',
        'What the operation applies to.'
      ),
      query: documentedSchema(
        v2DeleteCustomSearchSourceSetupContract.query,
        'DeleteCustomSearchSourceSetupQuery',
        'Delete custom Search source setup query',
        'Revision the setup was read at.'
      ),
      response: documentedSchema(
        v2DeleteCustomSearchSourceSetupContract.response.schema,
        'DeleteCustomSearchSourceSetupResponse',
        'Delete custom Search source setup response',
        'Confirmation that the setup was removed.'
      ),
    }
  ),
]
