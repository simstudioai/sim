import { FlooIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'

export const FlooBlock: BlockConfig = {
  type: 'floo',
  name: 'Floo',
  description: 'Build and run production web apps with your agent',
  longDescription:
    'Integrate Floo into workflows to list apps, create apps, and track deploys through the Floo MCP server. Floo provides hosting, Postgres, auth, scheduled jobs, and storage for agent-built web apps in production.',
  docsLink: 'https://docs.sim.ai/integrations/floo',
  category: 'tools',
  integrationType: IntegrationType.DevOps,
  bgColor: '#0B5FFF',
  icon: FlooIcon,
  authMode: AuthMode.ApiKey,
  canvasPresentation: {
    defaultTitle: 'Floo',
    sentences: {
      byOperation: {
        list_apps: ['List apps', { text: ', in organization', field: 'orgId' }],
        create_app: [{ text: 'Create app', field: 'appName', core: true }],
        list_deploys: [{ text: 'List deploys of app', field: 'appId', core: true }],
      },
    },
  },

  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'List Apps', id: 'list_apps' },
        { label: 'Create App', id: 'create_app' },
        { label: 'List Deploys', id: 'list_deploys' },
      ],
      value: () => 'list_apps',
    },
    {
      id: 'orgId',
      title: 'Organization ID',
      type: 'short-input',
      placeholder: 'Enter organization ID (optional)',
      required: false,
      condition: { field: 'operation', value: ['list_apps', 'create_app'] },
    },
    {
      id: 'appName',
      title: 'App Name',
      type: 'short-input',
      placeholder: 'Enter app name',
      required: { field: 'operation', value: 'create_app' },
      condition: { field: 'operation', value: 'create_app' },
    },
    {
      id: 'appId',
      title: 'App ID',
      type: 'short-input',
      placeholder: 'Enter app ID',
      required: { field: 'operation', value: 'list_deploys' },
      condition: { field: 'operation', value: 'list_deploys' },
    },
    {
      id: 'apiKey',
      title: 'API Key',
      type: 'short-input',
      placeholder: 'Enter your Floo API key',
      required: true,
      password: true,
      hideWhenHosted: true,
    },
  ],

  tools: {
    access: ['floo_list_apps', 'floo_create_app', 'floo_list_deploys'],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'create_app':
            return 'floo_create_app'
          case 'list_deploys':
            return 'floo_list_deploys'
          default:
            return 'floo_list_apps'
        }
      },
      params: (params) => ({
        name: params.appName,
      }),
    },
  },

  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    orgId: { type: 'string', description: 'Organization ID' },
    appName: { type: 'string', description: 'Name for the new app' },
    appId: { type: 'string', description: 'ID of the app to list deploys for' },
    apiKey: { type: 'string', description: 'Floo API key' },
  },

  outputs: {
    content: { type: 'string', description: 'Text content returned by the Floo MCP tool' },
    result: { type: 'json', description: 'Structured result returned by the Floo MCP tool' },
    isError: { type: 'boolean', description: 'Whether the Floo MCP tool reported an error' },
  },
}

export const FlooBlockMeta = {
  tags: ['cloud', 'ci-cd'],
  url: 'https://getfloo.com',
  templates: [
    {
      icon: FlooIcon,
      title: 'Floo app inventory',
      prompt:
        'Build a workflow that lists the Floo apps in my organization and writes a tidy inventory of app names and IDs to a table.',
      modules: ['tables', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'hosting'],
    },
    {
      icon: FlooIcon,
      title: 'Floo deploy watcher',
      prompt:
        'Create a workflow that lists recent deploys for a Floo app and posts a summary of the latest deploy status to Slack.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'deploys'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: FlooIcon,
      title: 'Floo new app starter',
      prompt:
        'Build a workflow that creates a new Floo app from a name collected in a form, then confirms the app was created.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'hosting'],
    },
    {
      icon: FlooIcon,
      title: 'Floo deploy report',
      prompt:
        'Create a workflow that lists deploys for each Floo app in my organization and compiles a weekly deploy report.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'reporting'],
    },
    {
      icon: FlooIcon,
      title: 'Floo failed deploy alert',
      prompt:
        'Build a workflow that checks recent Floo deploys and sends an email alert when a deploy reports an error.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'alerts'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: FlooIcon,
      title: 'Floo app creator from tickets',
      prompt:
        'Create a workflow that watches new Linear issues labeled new-app, creates a Floo app for each one, and comments back with the result.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'automation'],
      alsoIntegrations: ['linear'],
    },
    {
      icon: FlooIcon,
      title: 'Floo portfolio checker',
      prompt:
        'Build a workflow that lists Floo apps across my organization and flags any app with no recent deploys.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'hosting'],
    },
  ],
  skills: [
    {
      name: 'list-floo-apps',
      description:
        'List the Floo apps in an organization. Use to build an inventory or to find an app ID before checking its deploys.',
      content:
        '# List Floo Apps\n\nList the apps an organization runs on Floo.\n\n## Steps\n1. Use List Apps, passing the organization ID if you have one.\n2. Read the returned result for each app\u2019s name and ID.\n\n## Output\nReturn a tidy list of app names with their IDs.',
    },
    {
      name: 'create-floo-app',
      description:
        'Create a new Floo app by name. Use when a workflow needs a fresh production web app on Floo.',
      content:
        '# Create Floo App\n\nCreate a production web app on Floo.\n\n## Steps\n1. Use Create App with the app name, and the organization ID if you have one.\n2. Read the returned result for the new app\u2019s ID and status.\n\n## Output\nReturn the new app name, ID, and creation status.',
    },
    {
      name: 'check-floo-deploys',
      description:
        'List recent deploys for a Floo app to check whether the latest deploy is live or failed.',
      content:
        '# Check Floo Deploys\n\nCheck the deploy history of a Floo app.\n\n## Steps\n1. Find the app ID first with List Apps if you only have the app name.\n2. Use List Deploys with the app ID.\n3. Read the most recent deploy and its status.\n\n## Output\nReport the latest deploy status and when it ran. If it failed, surface the error text from the result.',
    },
  ],
} as const satisfies BlockMeta
