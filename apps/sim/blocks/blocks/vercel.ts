import { VercelIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  isToolCall,
  mapperOperation,
  NO_CHANGE_OPTION,
  noChangeOptionsUnless,
  parseOptionalBooleanInput,
  withSavedCredential,
} from '@/blocks/utils'
import { getTrigger } from '@/triggers'

/**
 * What a new deployment targets. `project` is the advanced-mode override for
 * `name`, so an advanced user has only the second filled — first available wins.
 */
const DEPLOY_TARGET_PROJECT_FIELD = ['name', 'project'] as const

/** Vercel's since/until filters are Unix timestamps in milliseconds. */
const EPOCH_MS_WAND = {
  enabled: true,
  prompt:
    'Convert the described date or time to a Unix timestamp in milliseconds (UTC), e.g. "yesterday" -> epoch ms for yesterday at 00:00 UTC. Return ONLY the number.',
  placeholder: 'Describe the time (e.g., "yesterday", "7 days ago")...',
  generationType: 'timestamp',
} as const

export const VercelBlock: BlockConfig = {
  type: 'vercel',
  hideFromToolbar: true,
  sunset: { status: 'legacy', replacedBy: 'vercel_v2' },
  name: 'Vercel',
  description: 'Manage Vercel deployments, projects, and infrastructure',
  longDescription:
    'Integrate with Vercel to manage deployments and instant rollbacks, projects, domains, DNS records, environment variables, aliases, Edge Configs, webhooks, deployment checks, team members, and the activity log.',
  docsLink: 'https://docs.sim.ai/integrations/vercel',
  category: 'tools',
  integrationType: IntegrationType.DevOps,
  bgColor: '#171717',
  icon: VercelIcon,
  canvasPresentation: {
    defaultTitle: 'Vercel',
    triggerSentences: {
      default: [
        'Run on',
        { field: 'selectedTriggerId', core: true },
        { text: 'in team', field: 'teamId' },
        { text: ', for projects', field: 'filterProjectIds' },
      ],
    },
    sentences: {
      byOperation: {
        list_deployments: [
          'List deployments',
          { text: ', for project', field: 'deploymentsProjectId' },
          { text: ', targeting', field: 'target' },
          { text: ', in state', field: 'state' },
        ],
        get_deployment: [{ text: 'Read deployment', field: 'deploymentId', core: true }],
        create_deployment: [
          { text: 'Deploy project', field: DEPLOY_TARGET_PROJECT_FIELD, core: true },
          { text: 'to', field: 'deployTarget' },
          { text: ', redeploying from', field: 'redeployId' },
        ],
        cancel_deployment: [{ text: 'Cancel deployment', field: 'deploymentId', core: true }],
        delete_deployment: [{ text: 'Delete deployment', field: 'deploymentId', core: true }],
        get_deployment_events: [
          {
            text: 'Read build and runtime logs for deployment',
            field: 'deploymentId',
            core: true,
          },
          { text: ', up to', field: 'eventsLimit', after: 'events' },
        ],
        list_deployment_files: [
          { text: 'List files in deployment', field: 'deploymentId', core: true },
        ],
        promote_deployment: [
          {
            text: 'Promote deployment',
            field: 'deploymentId',
            after: 'to production',
            core: true,
          },
          { text: 'for project', field: 'projectId' },
        ],
        rollback_deployment: [
          { text: 'Roll back production to deployment', field: 'deploymentId', core: true },
          { text: 'for project', field: 'projectId' },
        ],
        list_deployment_aliases: [
          { text: 'List aliases of deployment', field: 'deploymentId', core: true },
        ],
        list_projects: ['List projects', { text: ', matching', field: 'search' }],
        get_project: [{ text: 'Read project', field: 'projectId', core: true }],
        create_project: [
          { text: 'Create project', field: 'projectName', core: true },
          { text: ', built with', field: 'framework' },
          { text: ', rooted at', field: 'rootDirectory' },
        ],
        update_project: [
          { text: 'Update project', field: 'projectId', core: true },
          { text: ', renaming to', field: 'updateProjectName' },
          { text: ', setting framework to', field: 'framework' },
        ],
        delete_project: [{ text: 'Delete project', field: 'projectId', core: true }],
        pause_project: [{ text: 'Pause project', field: 'projectId', core: true }],
        unpause_project: [{ text: 'Unpause project', field: 'projectId', core: true }],
        list_project_domains: [
          { text: 'List domains on project', field: 'projectId', core: true },
          { text: ', up to', field: 'projectDomainsLimit', after: 'domains' },
        ],
        get_project_domain: [
          { text: 'Read domain', field: 'domainName', core: true },
          { text: 'on project', field: 'projectId', core: true },
        ],
        add_project_domain: [
          { text: 'Add domain', field: 'domainName', core: true },
          { text: 'to project', field: 'projectId' },
          { text: ', redirecting to', field: 'updateDomainRedirect' },
        ],
        update_project_domain: [
          { text: 'Update domain', field: 'domainName', core: true },
          { text: 'on project', field: 'projectId' },
          { text: ', redirecting to', field: 'updateDomainRedirect' },
        ],
        verify_project_domain: [
          { text: 'Verify domain', field: 'domainName', core: true },
          { text: 'on project', field: 'projectId' },
        ],
        remove_project_domain: [
          { text: 'Remove domain', field: 'domainName', core: true },
          { text: 'from project', field: 'projectId' },
        ],
        get_env_vars: [
          {
            text: 'Read environment variables for project',
            field: 'projectId',
            core: true,
          },
          { text: ', on branch', field: 'envVarsGitBranch' },
        ],
        get_env_var: [
          { text: 'Read environment variable', field: 'envId', core: true },
          { text: 'in project', field: 'projectId' },
        ],
        create_env_var: [
          { text: 'Create environment variable', field: 'envKey', core: true },
          { text: 'in project', field: 'projectId' },
          { text: ', for', field: 'envTarget' },
        ],
        update_env_var: [
          { text: 'Update environment variable', field: 'envId', core: true },
          { text: 'in project', field: 'projectId' },
          { text: ', setting key to', field: 'envKey' },
        ],
        delete_env_var: [
          { text: 'Delete environment variable', field: 'envId', core: true },
          { text: 'from project', field: 'projectId' },
        ],
        list_domains: ['List all domains in the account'],
        get_domain: [{ text: 'Read domain', field: 'domainName', core: true }],
        add_domain: [
          { text: 'Add domain', field: 'domainName', after: 'to the account', core: true },
        ],
        delete_domain: [
          {
            text: 'Delete domain',
            field: 'domainName',
            after: 'from the account',
            core: true,
          },
        ],
        get_domain_config: [
          { text: 'Read DNS configuration for domain', field: 'domainName', core: true },
        ],
        list_dns_records: [
          { text: 'List DNS records for domain', field: 'domainName', core: true },
          { text: ', up to', field: 'dnsRecordsLimit', after: 'records' },
        ],
        create_dns_record: [
          { text: 'Create a DNS record on', field: 'domainName', core: true },
          { text: ', named', field: 'recordName' },
          { text: ', of type', field: 'recordType' },
        ],
        update_dns_record: [
          { text: 'Update DNS record', field: 'recordId', core: true },
          { text: ', setting name to', field: 'updateRecordName' },
          { text: ', pointing to', field: 'updateRecordValue' },
        ],
        delete_dns_record: [
          { text: 'Delete DNS record', field: 'recordId', core: true },
          { text: 'from domain', field: 'domainName' },
        ],
        list_aliases: ['List aliases in the account'],
        get_alias: [{ text: 'Read alias', field: 'aliasId', core: true }],
        create_alias: [
          { text: 'Assign alias', field: 'aliasName', core: true },
          { text: 'to deployment', field: 'aliasDeploymentId' },
          { text: ', redirecting to', field: 'aliasRedirect' },
        ],
        delete_alias: [{ text: 'Delete alias', field: 'aliasId', core: true }],
        list_edge_configs: ['List Edge Config stores'],
        get_edge_config: [{ text: 'Read Edge Config store', field: 'edgeConfigId', core: true }],
        create_edge_config: [
          { text: 'Create Edge Config store', field: 'edgeConfigSlug', core: true },
        ],
        get_edge_config_items: [
          { text: 'Read every item in Edge Config', field: 'edgeConfigId', core: true },
        ],
        get_edge_config_item: [
          { text: 'Read item', field: 'edgeConfigItemKey', core: true },
          { text: 'from Edge Config', field: 'edgeConfigId' },
        ],
        update_edge_config_items: [
          { text: 'Write items to Edge Config', field: 'edgeConfigId', core: true },
        ],
        delete_edge_config: [
          { text: 'Delete Edge Config store', field: 'edgeConfigId', core: true },
        ],
        list_webhooks: ['List webhooks'],
        get_webhook: [{ text: 'Read webhook', field: 'webhookId', core: true }],
        create_webhook: [
          { text: 'Create a webhook posting to', field: 'webhookUrl', core: true },
          { text: ', on events', field: 'webhookEvents' },
          { text: ', for projects', field: 'webhookProjectIds' },
        ],
        delete_webhook: [{ text: 'Delete webhook', field: 'webhookId', core: true }],
        list_checks: [
          { text: 'List checks on deployment', field: 'checkDeploymentId', core: true },
        ],
        get_check: [
          { text: 'Read check', field: 'checkId', core: true },
          { text: 'on deployment', field: 'checkDeploymentId' },
        ],
        create_check: [
          { text: 'Create check', field: 'checkName', core: true },
          { text: 'on deployment', field: 'checkDeploymentId' },
        ],
        update_check: [
          { text: 'Update check', field: 'checkId', core: true },
          { text: 'on deployment', field: 'checkDeploymentId' },
          { text: ', setting status to', field: 'checkStatus' },
        ],
        rerequest_check: [
          { text: 'Rerun check', field: 'checkId', core: true },
          { text: 'on deployment', field: 'checkDeploymentId' },
        ],
        list_teams: ['List teams', { text: ', up to', field: 'teamsLimit', after: 'results' }],
        get_team: [{ text: 'Read team', field: 'teamIdParam', core: true }],
        list_team_members: [
          { text: 'List members of team', field: 'teamIdParam', core: true },
          { text: ', with role', field: 'memberRole' },
          { text: ', matching', field: 'teamMembersSearch' },
        ],
        invite_team_member: [
          { text: 'Invite', field: 'memberEmail', core: true },
          { text: 'to team', field: 'teamIdParam' },
          { text: 'as', field: 'teamMemberRole' },
        ],
        update_team_member: [
          { text: 'Update team member', field: 'memberUid', core: true },
          { text: 'in team', field: 'teamIdParam' },
          { text: ', setting role to', field: 'teamMemberRole' },
        ],
        remove_team_member: [
          { text: 'Remove member', field: 'memberUid', core: true },
          { text: 'from team', field: 'teamIdParam' },
        ],
        get_user: ['Read the authenticated user'],
        list_events: ['List activity events', { text: ', of types', field: 'activityTypes' }],
      },
    },
  },
  authMode: AuthMode.ApiKey,
  triggers: {
    enabled: true,
    available: [
      'vercel_deployment_created',
      'vercel_deployment_ready',
      'vercel_deployment_error',
      'vercel_deployment_canceled',
      'vercel_project_created',
      'vercel_project_removed',
      'vercel_domain_created',
      'vercel_webhook',
    ],
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'List Deployments', id: 'list_deployments' },
        { label: 'Get Deployment', id: 'get_deployment' },
        { label: 'Create Deployment', id: 'create_deployment' },
        { label: 'Cancel Deployment', id: 'cancel_deployment' },
        { label: 'Delete Deployment', id: 'delete_deployment' },
        { label: 'Get Deployment Logs', id: 'get_deployment_events' },
        { label: 'List Deployment Files', id: 'list_deployment_files' },
        { label: 'Promote Deployment', id: 'promote_deployment' },
        { label: 'Roll Back Deployment', id: 'rollback_deployment' },
        { label: 'List Deployment Aliases', id: 'list_deployment_aliases' },
        { label: 'List Projects', id: 'list_projects' },
        { label: 'Get Project', id: 'get_project' },
        { label: 'Create Project', id: 'create_project' },
        { label: 'Update Project', id: 'update_project' },
        { label: 'Delete Project', id: 'delete_project' },
        { label: 'Pause Project', id: 'pause_project' },
        { label: 'Unpause Project', id: 'unpause_project' },
        { label: 'List Project Domains', id: 'list_project_domains' },
        { label: 'Get Project Domain', id: 'get_project_domain' },
        { label: 'Add Project Domain', id: 'add_project_domain' },
        { label: 'Update Project Domain', id: 'update_project_domain' },
        { label: 'Verify Project Domain', id: 'verify_project_domain' },
        { label: 'Remove Project Domain', id: 'remove_project_domain' },
        { label: 'Get Environment Variables', id: 'get_env_vars' },
        { label: 'Get Environment Variable', id: 'get_env_var' },
        { label: 'Create Environment Variable', id: 'create_env_var' },
        { label: 'Update Environment Variable', id: 'update_env_var' },
        { label: 'Delete Environment Variable', id: 'delete_env_var' },
        { label: 'List Domains', id: 'list_domains' },
        { label: 'Get Domain', id: 'get_domain' },
        { label: 'Add Domain', id: 'add_domain' },
        { label: 'Delete Domain', id: 'delete_domain' },
        { label: 'Get Domain Config', id: 'get_domain_config' },
        { label: 'List DNS Records', id: 'list_dns_records' },
        { label: 'Create DNS Record', id: 'create_dns_record' },
        { label: 'Update DNS Record', id: 'update_dns_record' },
        { label: 'Delete DNS Record', id: 'delete_dns_record' },
        { label: 'List Aliases', id: 'list_aliases' },
        { label: 'Get Alias', id: 'get_alias' },
        { label: 'Create Alias', id: 'create_alias' },
        { label: 'Delete Alias', id: 'delete_alias' },
        { label: 'List Edge Configs', id: 'list_edge_configs' },
        { label: 'Get Edge Config', id: 'get_edge_config' },
        { label: 'Create Edge Config', id: 'create_edge_config' },
        { label: 'Get Edge Config Items', id: 'get_edge_config_items' },
        { label: 'Get Edge Config Item', id: 'get_edge_config_item' },
        { label: 'Update Edge Config Items', id: 'update_edge_config_items' },
        { label: 'Delete Edge Config', id: 'delete_edge_config' },
        { label: 'List Webhooks', id: 'list_webhooks' },
        { label: 'Get Webhook', id: 'get_webhook' },
        { label: 'Create Webhook', id: 'create_webhook' },
        { label: 'Delete Webhook', id: 'delete_webhook' },
        { label: 'List Checks', id: 'list_checks' },
        { label: 'Get Check', id: 'get_check' },
        { label: 'Create Check', id: 'create_check' },
        { label: 'Update Check', id: 'update_check' },
        { label: 'Rerequest Check', id: 'rerequest_check' },
        { label: 'List Teams', id: 'list_teams' },
        { label: 'Get Team', id: 'get_team' },
        { label: 'List Team Members', id: 'list_team_members' },
        { label: 'Invite Team Member', id: 'invite_team_member' },
        { label: 'Update Team Member', id: 'update_team_member' },
        { label: 'Remove Team Member', id: 'remove_team_member' },
        { label: 'Get User', id: 'get_user' },
        { label: 'List Activity Events', id: 'list_events' },
      ],
      value: () => 'list_deployments',
    },
    {
      id: 'apiKey',
      title: 'API Key',
      type: 'short-input',
      placeholder: 'Enter Vercel Access Token',
      required: true,
      password: true,
    },

    {
      id: 'deploymentsProjectId',
      title: 'Project ID',
      type: 'short-input',
      placeholder: 'Filter by project ID or name (optional)',
      condition: { field: 'operation', value: 'list_deployments' },
      mode: 'advanced',
    },
    {
      id: 'target',
      title: 'Target',
      type: 'dropdown',
      options: [
        { label: 'All', id: '' },
        { label: 'Production', id: 'production' },
        { label: 'Staging', id: 'staging' },
      ],
      condition: { field: 'operation', value: 'list_deployments' },
      mode: 'advanced',
    },
    {
      id: 'state',
      title: 'State',
      type: 'dropdown',
      options: [
        { label: 'All', id: '' },
        { label: 'Ready', id: 'READY' },
        { label: 'Building', id: 'BUILDING' },
        { label: 'Error', id: 'ERROR' },
        { label: 'Queued', id: 'QUEUED' },
        { label: 'Initializing', id: 'INITIALIZING' },
        { label: 'Canceled', id: 'CANCELED' },
        { label: 'Blocked', id: 'BLOCKED' },
      ],
      condition: { field: 'operation', value: 'list_deployments' },
      mode: 'advanced',
    },
    {
      id: 'deploymentsApp',
      title: 'App Name',
      type: 'short-input',
      placeholder: 'Filter by deployment name (optional)',
      condition: { field: 'operation', value: 'list_deployments' },
      mode: 'advanced',
    },
    {
      id: 'deploymentsSince',
      title: 'Since',
      type: 'short-input',
      placeholder: 'Only deployments created after this timestamp, in ms (optional)',
      condition: { field: 'operation', value: 'list_deployments' },
      mode: 'advanced',
      wandConfig: EPOCH_MS_WAND,
    },
    {
      id: 'deploymentsUntil',
      title: 'Until',
      type: 'short-input',
      placeholder: "Timestamp in ms; pass the previous page's nextTimestamp (optional)",
      condition: { field: 'operation', value: 'list_deployments' },
      mode: 'advanced',
      wandConfig: EPOCH_MS_WAND,
    },
    {
      id: 'deploymentsLimit',
      title: 'Limit',
      type: 'short-input',
      placeholder: 'Maximum number of deployments to return (optional)',
      condition: { field: 'operation', value: 'list_deployments' },
      mode: 'advanced',
    },
    {
      id: 'deploymentsBranch',
      title: 'Branch',
      type: 'short-input',
      placeholder: 'Filter by Git branch, e.g. main (optional)',
      condition: { field: 'operation', value: 'list_deployments' },
      mode: 'advanced',
    },
    {
      id: 'deploymentsSha',
      title: 'Commit SHA',
      type: 'short-input',
      placeholder: 'Filter by Git commit SHA (optional)',
      condition: { field: 'operation', value: 'list_deployments' },
      mode: 'advanced',
    },
    {
      id: 'deploymentsRollbackCandidate',
      title: 'Rollback Candidates',
      type: 'dropdown',
      options: [
        { label: 'All', id: '' },
        { label: 'Rollback candidates only', id: 'true' },
        { label: 'Exclude rollback candidates', id: 'false' },
      ],
      condition: { field: 'operation', value: 'list_deployments' },
      mode: 'advanced',
    },
    {
      id: 'deploymentId',
      title: 'Deployment ID',
      type: 'short-input',
      placeholder: 'Enter deployment ID or hostname',
      condition: {
        field: 'operation',
        value: [
          'get_deployment',
          'cancel_deployment',
          'delete_deployment',
          'get_deployment_events',
          'list_deployment_files',
          'promote_deployment',
          'rollback_deployment',
          'list_deployment_aliases',
        ],
      },
      required: {
        field: 'operation',
        value: [
          'get_deployment',
          'cancel_deployment',
          'delete_deployment',
          'get_deployment_events',
          'list_deployment_files',
          'promote_deployment',
          'rollback_deployment',
          'list_deployment_aliases',
        ],
      },
    },
    {
      id: 'rollbackDescription',
      title: 'Reason',
      type: 'short-input',
      placeholder: 'Why production is being rolled back (optional)',
      condition: { field: 'operation', value: 'rollback_deployment' },
      mode: 'advanced',
    },
    {
      id: 'withGitRepoInfo',
      title: 'Include Git Repo Info',
      type: 'dropdown',
      options: [
        { label: 'No', id: '' },
        { label: 'Yes', id: 'true' },
      ],
      condition: { field: 'operation', value: 'get_deployment' },
      mode: 'advanced',
    },
    {
      id: 'eventsDirection',
      title: 'Direction',
      type: 'dropdown',
      options: [
        { label: 'Forward (default)', id: '' },
        { label: 'Backward', id: 'backward' },
      ],
      condition: { field: 'operation', value: 'get_deployment_events' },
      mode: 'advanced',
    },
    {
      id: 'eventsLimit',
      title: 'Limit',
      type: 'short-input',
      placeholder: 'Maximum number of events to return, -1 for all (optional)',
      condition: { field: 'operation', value: 'get_deployment_events' },
      mode: 'advanced',
    },
    {
      id: 'eventsSince',
      title: 'Since',
      type: 'short-input',
      placeholder: 'Timestamp to start pulling build logs from (optional)',
      condition: { field: 'operation', value: 'get_deployment_events' },
      mode: 'advanced',
      wandConfig: EPOCH_MS_WAND,
    },
    {
      id: 'eventsUntil',
      title: 'Until',
      type: 'short-input',
      placeholder: 'Timestamp to stop pulling build logs at (optional)',
      condition: { field: 'operation', value: 'get_deployment_events' },
      mode: 'advanced',
      wandConfig: EPOCH_MS_WAND,
    },
    {
      id: 'name',
      title: 'Project Name',
      type: 'short-input',
      placeholder: 'Project name for the deployment',
      condition: { field: 'operation', value: 'create_deployment' },
      required: { field: 'operation', value: 'create_deployment' },
    },
    {
      id: 'project',
      title: 'Project ID',
      type: 'short-input',
      placeholder: 'Project ID (optional, overrides name)',
      condition: { field: 'operation', value: 'create_deployment' },
      mode: 'advanced',
    },
    {
      id: 'redeployId',
      title: 'Redeploy From',
      type: 'short-input',
      placeholder: 'Existing deployment ID to redeploy (optional)',
      condition: { field: 'operation', value: 'create_deployment' },
      mode: 'advanced',
    },
    {
      id: 'deployTarget',
      title: 'Target',
      type: 'dropdown',
      options: [
        { label: 'Preview', id: '' },
        { label: 'Production', id: 'production' },
        { label: 'Staging', id: 'staging' },
      ],
      condition: { field: 'operation', value: 'create_deployment' },
      mode: 'advanced',
    },
    {
      id: 'deploymentGitSource',
      title: 'Git Source',
      type: 'code',
      placeholder: '{"type":"github","org":"owner","repo":"repo","ref":"main"}',
      condition: { field: 'operation', value: 'create_deployment' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a Vercel deployment gitSource JSON object from the user\'s description. Shapes: {"type":"github","org":"<owner>","repo":"<repo>","ref":"<branch>"}, {"type":"gitlab","projectId":<id>,"ref":"<branch>"}, {"type":"bitbucket","owner":"<workspace>","slug":"<repo>","ref":"<branch>"}. Add "sha" only to pin a commit. Return ONLY the JSON object.',
        placeholder: 'Describe the repository and branch to deploy...',
        generationType: 'json-object',
      },
    },
    {
      id: 'deploymentForceNew',
      title: 'Force New Deployment',
      type: 'dropdown',
      options: [
        { label: 'No', id: '' },
        { label: 'Yes', id: '1' },
      ],
      condition: { field: 'operation', value: 'create_deployment' },
      mode: 'advanced',
    },
    {
      id: 'deploymentCustomEnvironment',
      title: 'Custom Environment',
      type: 'short-input',
      placeholder: 'Custom environment slug or ID, overrides Target (optional)',
      condition: { field: 'operation', value: 'create_deployment' },
      mode: 'advanced',
    },
    {
      id: 'deploymentWithLatestCommit',
      title: 'Redeploy Latest Commit',
      type: 'switch',
      condition: { field: 'operation', value: 'create_deployment' },
      mode: 'advanced',
    },
    {
      id: 'deploymentMeta',
      title: 'Metadata',
      type: 'code',
      placeholder: '{"source":"sim","ticket":"123"}',
      condition: { field: 'operation', value: 'create_deployment' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JSON object of deployment metadata from the user\'s description. Keys and values must both be strings, at most 100 keys, e.g. {"source":"sim","ticket":"123"}. Return ONLY the JSON object.',
        placeholder: 'Describe the metadata to attach...',
        generationType: 'json-object',
      },
    },
    {
      id: 'deploymentProjectSettings',
      title: 'Project Settings',
      type: 'code',
      placeholder: '{"framework":"nextjs","buildCommand":"npm run build"}',
      condition: { field: 'operation', value: 'create_deployment' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a Vercel projectSettings JSON object from the user\'s description. Allowed keys: framework, buildCommand, installCommand, devCommand, outputDirectory, rootDirectory, nodeVersion, commandForIgnoringBuildStep, serverlessFunctionRegion, sourceFilesOutsideRootDirectory, skipGitConnectDuringLink. Example: {"framework":"nextjs","buildCommand":"npm run build"}. Return ONLY the JSON object.',
        placeholder: 'Describe the build settings...',
        generationType: 'json-object',
      },
    },

    {
      id: 'search',
      title: 'Search',
      type: 'short-input',
      placeholder: 'Search projects by name (optional)',
      condition: { field: 'operation', value: 'list_projects' },
      mode: 'advanced',
    },
    {
      id: 'projectsFrom',
      title: 'From',
      type: 'short-input',
      placeholder: "Continuation token from the previous response's nextFrom output (optional)",
      condition: { field: 'operation', value: 'list_projects' },
      mode: 'advanced',
    },
    {
      id: 'projectsRepo',
      title: 'Repository',
      type: 'short-input',
      placeholder: 'Only projects connected to this repo, e.g. owner/repo (optional)',
      condition: { field: 'operation', value: 'list_projects' },
      mode: 'advanced',
    },
    {
      id: 'projectId',
      title: 'Project ID',
      type: 'short-input',
      placeholder: 'Enter project ID or name',
      condition: {
        field: 'operation',
        value: [
          'get_project',
          'update_project',
          'delete_project',
          'pause_project',
          'unpause_project',
          'list_project_domains',
          'add_project_domain',
          'remove_project_domain',
          'update_project_domain',
          'verify_project_domain',
          'promote_deployment',
          'rollback_deployment',
          'get_project_domain',
          'get_env_vars',
          'get_env_var',
          'create_env_var',
          'update_env_var',
          'delete_env_var',
        ],
      },
      required: {
        field: 'operation',
        value: [
          'get_project',
          'update_project',
          'delete_project',
          'pause_project',
          'unpause_project',
          'list_project_domains',
          'add_project_domain',
          'remove_project_domain',
          'update_project_domain',
          'verify_project_domain',
          'promote_deployment',
          'rollback_deployment',
          'get_project_domain',
          'get_env_vars',
          'get_env_var',
          'create_env_var',
          'update_env_var',
          'delete_env_var',
        ],
      },
    },
    {
      id: 'projectName',
      title: 'Project Name',
      type: 'short-input',
      placeholder: 'Name for the new project',
      condition: { field: 'operation', value: 'create_project' },
      required: { field: 'operation', value: 'create_project' },
    },
    {
      id: 'updateProjectName',
      title: 'New Project Name',
      type: 'short-input',
      placeholder: 'Rename the project (optional — leave blank to keep)',
      condition: { field: 'operation', value: 'update_project' },
      mode: 'advanced',
    },
    {
      id: 'framework',
      title: 'Framework',
      type: 'dropdown',
      options: [
        { label: 'Auto-detect', id: '' },
        { label: 'Next.js', id: 'nextjs' },
        { label: 'Remix', id: 'remix' },
        { label: 'Vite', id: 'vite' },
        { label: 'Nuxt', id: 'nuxtjs' },
        { label: 'SvelteKit', id: 'sveltekit' },
        { label: 'Astro', id: 'astro' },
        { label: 'Gatsby', id: 'gatsby' },
        { label: 'Other', id: 'other' },
      ],
      condition: { field: 'operation', value: ['create_project', 'update_project'] },
      mode: 'advanced',
    },
    {
      id: 'buildCommand',
      title: 'Build Command',
      type: 'short-input',
      placeholder: 'Custom build command (optional)',
      condition: { field: 'operation', value: ['create_project', 'update_project'] },
      mode: 'advanced',
    },
    {
      id: 'outputDirectory',
      title: 'Output Directory',
      type: 'short-input',
      placeholder: 'Output directory (optional)',
      condition: { field: 'operation', value: ['create_project', 'update_project'] },
      mode: 'advanced',
    },
    {
      id: 'installCommand',
      title: 'Install Command',
      type: 'short-input',
      placeholder: 'Install command (optional)',
      condition: { field: 'operation', value: ['create_project', 'update_project'] },
      mode: 'advanced',
    },
    {
      id: 'rootDirectory',
      title: 'Root Directory',
      type: 'short-input',
      placeholder: 'Subdirectory of the repo to deploy from (optional)',
      condition: { field: 'operation', value: ['create_project', 'update_project'] },
      mode: 'advanced',
    },
    {
      id: 'nodeVersion',
      title: 'Node.js Version',
      type: 'short-input',
      placeholder: 'e.g. 22.x, 20.x, 18.x (optional)',
      condition: { field: 'operation', value: ['create_project', 'update_project'] },
      mode: 'advanced',
    },
    {
      id: 'devCommand',
      title: 'Dev Command',
      type: 'short-input',
      placeholder: 'Custom dev server command (optional)',
      condition: { field: 'operation', value: ['create_project', 'update_project'] },
      mode: 'advanced',
    },
    {
      id: 'commandForIgnoringBuildStep',
      title: 'Ignored Build Step',
      type: 'short-input',
      placeholder: 'Command that skips the build on exit code 0 (optional)',
      condition: { field: 'operation', value: ['create_project', 'update_project'] },
      mode: 'advanced',
    },
    {
      id: 'serverlessFunctionRegion',
      title: 'Functions Region',
      type: 'short-input',
      placeholder: 'Region for Vercel Functions, e.g. iad1 (optional)',
      condition: { field: 'operation', value: ['create_project', 'update_project'] },
      mode: 'advanced',
    },
    {
      id: 'gitRepository',
      title: 'Git Repository',
      type: 'code',
      placeholder: '{"type":"github","repo":"owner/repo"}',
      condition: { field: 'operation', value: 'create_project' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a Vercel gitRepository JSON object from the user\'s description: {"type":"<github|gitlab|bitbucket>","repo":"<owner>/<repo>"}. Return ONLY the JSON object.',
        placeholder: 'Describe the repository to connect...',
        generationType: 'json-object',
      },
    },
    {
      id: 'environmentVariables',
      title: 'Environment Variables',
      type: 'code',
      placeholder:
        '[{"key":"API_URL","value":"https://example.com","target":["production","preview"],"type":"plain"}]',
      condition: { field: 'operation', value: 'create_project' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JSON array of Vercel environment variables from the user\'s description. Each item: {"key":"NAME","value":"value","target":["production","preview","development"],"type":"plain|encrypted|sensitive"}; gitBranch is allowed only with target preview. Return ONLY the JSON array.',
        placeholder: 'Describe the variables to create...',
        generationType: 'json-array',
      },
    },

    {
      id: 'projectDomainsLimit',
      title: 'Limit',
      type: 'short-input',
      placeholder: 'Maximum number of domains to return, up to 100 (optional)',
      condition: { field: 'operation', value: 'list_project_domains' },
      mode: 'advanced',
    },
    {
      id: 'projectDomainsTarget',
      title: 'Target',
      type: 'dropdown',
      options: [
        { label: 'All', id: '' },
        { label: 'Production', id: 'production' },
        { label: 'Preview', id: 'preview' },
      ],
      condition: { field: 'operation', value: 'list_project_domains' },
      mode: 'advanced',
    },
    {
      id: 'projectDomainsVerified',
      title: 'Verification',
      type: 'dropdown',
      options: [
        { label: 'All', id: '' },
        { label: 'Verified', id: 'true' },
        { label: 'Unverified', id: 'false' },
      ],
      condition: { field: 'operation', value: 'list_project_domains' },
      mode: 'advanced',
    },
    {
      id: 'domainName',
      title: 'Domain',
      type: 'short-input',
      placeholder: 'Enter domain name (e.g., example.com)',
      condition: {
        field: 'operation',
        value: [
          'add_project_domain',
          'get_project_domain',
          'remove_project_domain',
          'update_project_domain',
          'verify_project_domain',
          'get_domain',
          'delete_domain',
          'get_domain_config',
          'list_dns_records',
          'create_dns_record',
          'delete_dns_record',
          'add_domain',
        ],
      },
      required: {
        field: 'operation',
        value: [
          'add_project_domain',
          'get_project_domain',
          'remove_project_domain',
          'update_project_domain',
          'verify_project_domain',
          'get_domain',
          'delete_domain',
          'get_domain_config',
          'list_dns_records',
          'create_dns_record',
          'delete_dns_record',
          'add_domain',
        ],
      },
    },

    {
      id: 'updateDomainRedirect',
      title: 'Redirect To',
      type: 'short-input',
      placeholder: 'Target domain to redirect to (optional)',
      condition: { field: 'operation', value: ['update_project_domain', 'add_project_domain'] },
      mode: 'advanced',
    },
    {
      id: 'updateDomainRedirectStatusCode',
      title: 'Redirect Status Code',
      type: 'dropdown',
      options: [
        { label: 'None', id: '' },
        { label: '301 (Permanent)', id: '301' },
        { label: '302 (Temporary)', id: '302' },
        { label: '307 (Temporary)', id: '307' },
        { label: '308 (Permanent)', id: '308' },
      ],
      condition: { field: 'operation', value: ['update_project_domain', 'add_project_domain'] },
      mode: 'advanced',
    },
    {
      id: 'updateDomainGitBranch',
      title: 'Git Branch',
      type: 'short-input',
      placeholder: 'Git branch to link the domain to (optional)',
      condition: { field: 'operation', value: ['update_project_domain', 'add_project_domain'] },
      mode: 'advanced',
    },
    {
      id: 'projectDomainCustomEnvironmentId',
      title: 'Custom Environment ID',
      type: 'short-input',
      placeholder: 'Custom environment to link the domain to (optional)',
      condition: { field: 'operation', value: 'add_project_domain' },
      mode: 'advanced',
    },
    {
      id: 'removeRedirects',
      title: 'Remove Redirecting Domains',
      type: 'switch',
      condition: { field: 'operation', value: 'remove_project_domain' },
      mode: 'advanced',
    },
    {
      id: 'domainConfigProjectId',
      title: 'Project ID',
      type: 'short-input',
      placeholder: 'Project the domain will be added to, for tailored records (optional)',
      condition: { field: 'operation', value: 'get_domain_config' },
      mode: 'advanced',
    },
    {
      id: 'dnsRecordsLimit',
      title: 'Limit',
      type: 'short-input',
      placeholder: 'Maximum number of records to return (optional)',
      condition: { field: 'operation', value: 'list_dns_records' },
      mode: 'advanced',
    },
    {
      id: 'pageUntil',
      title: 'Until',
      type: 'short-input',
      placeholder: "Timestamp in ms; pass the previous page's nextTimestamp (optional)",
      condition: {
        field: 'operation',
        value: [
          'list_domains',
          'list_dns_records',
          'list_aliases',
          'list_project_domains',
          'list_events',
        ],
      },
      mode: 'advanced',
      wandConfig: EPOCH_MS_WAND,
    },

    {
      id: 'envId',
      title: 'Env Variable ID',
      type: 'short-input',
      placeholder: 'Environment variable ID',
      condition: { field: 'operation', value: ['get_env_var', 'update_env_var', 'delete_env_var'] },
      required: { field: 'operation', value: ['get_env_var', 'update_env_var', 'delete_env_var'] },
    },
    {
      id: 'envKey',
      title: 'Key',
      type: 'short-input',
      placeholder: 'Variable name (e.g., DATABASE_URL)',
      condition: { field: 'operation', value: ['create_env_var', 'update_env_var'] },
      required: { field: 'operation', value: 'create_env_var' },
    },
    {
      id: 'envValue',
      title: 'Value',
      type: 'short-input',
      placeholder: 'Variable value',
      condition: { field: 'operation', value: ['create_env_var', 'update_env_var'] },
      required: { field: 'operation', value: 'create_env_var' },
    },
    {
      id: 'envTarget',
      title: 'Target Environments',
      type: 'short-input',
      placeholder: 'production,preview,development',
      condition: { field: 'operation', value: ['create_env_var', 'update_env_var'] },
      required: { field: 'operation', value: 'create_env_var' },
    },
    {
      id: 'envType',
      title: 'Variable Type',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: noChangeOptionsUnless(
        ['create_env_var'],
        [
          { label: 'Plain', id: 'plain' },
          { label: 'Encrypted', id: 'encrypted' },
          { label: 'Sensitive', id: 'sensitive' },
          { label: 'System', id: 'system' },
        ]
      ),
      condition: { field: 'operation', value: ['create_env_var', 'update_env_var'] },
      mode: 'advanced',
    },
    {
      id: 'envGitBranch',
      title: 'Git Branch',
      type: 'short-input',
      placeholder: 'Git branch to associate with the variable (requires preview target)',
      condition: { field: 'operation', value: ['create_env_var', 'update_env_var'] },
      mode: 'advanced',
    },
    {
      id: 'envComment',
      title: 'Comment',
      type: 'short-input',
      placeholder: 'Context for this variable (max 500 chars)',
      condition: { field: 'operation', value: ['create_env_var', 'update_env_var'] },
      mode: 'advanced',
    },
    {
      id: 'envUpsert',
      title: 'Update If Exists',
      type: 'switch',
      condition: { field: 'operation', value: 'create_env_var' },
      mode: 'advanced',
    },
    {
      id: 'envVarsDecrypt',
      title: 'Decrypt Values',
      type: 'dropdown',
      options: [
        { label: 'No', id: '' },
        { label: 'Yes', id: 'true' },
      ],
      condition: { field: 'operation', value: 'get_env_vars' },
      mode: 'advanced',
    },
    {
      id: 'envVarsGitBranch',
      title: 'Git Branch',
      type: 'short-input',
      placeholder: 'Filter by git branch (requires preview target)',
      condition: { field: 'operation', value: 'get_env_vars' },
      mode: 'advanced',
    },

    {
      id: 'recordName',
      title: 'Record Name',
      type: 'short-input',
      placeholder: 'Subdomain (e.g., www)',
      condition: { field: 'operation', value: 'create_dns_record' },
      required: { field: 'operation', value: 'create_dns_record' },
    },
    {
      id: 'recordType',
      title: 'Record Type',
      type: 'dropdown',
      options: [
        { label: 'A', id: 'A' },
        { label: 'AAAA', id: 'AAAA' },
        { label: 'CNAME', id: 'CNAME' },
        { label: 'TXT', id: 'TXT' },
        { label: 'MX', id: 'MX' },
        { label: 'NS', id: 'NS' },
        { label: 'ALIAS', id: 'ALIAS' },
        { label: 'SRV', id: 'SRV' },
        { label: 'CAA', id: 'CAA' },
        { label: 'HTTPS', id: 'HTTPS' },
      ],
      condition: { field: 'operation', value: 'create_dns_record' },
      required: { field: 'operation', value: 'create_dns_record' },
    },
    {
      id: 'recordValue',
      title: 'Value',
      type: 'short-input',
      placeholder: 'Record value (e.g., IP address)',
      condition: {
        field: 'operation',
        value: 'create_dns_record',
        and: { field: 'recordType', value: ['SRV', 'HTTPS'], not: true },
      },
      required: {
        field: 'operation',
        value: 'create_dns_record',
        and: { field: 'recordType', value: ['SRV', 'HTTPS'], not: true },
      },
    },
    {
      id: 'recordMxPriority',
      title: 'MX Priority',
      type: 'short-input',
      placeholder: 'Priority for the MX record',
      condition: {
        field: 'operation',
        value: 'create_dns_record',
        and: { field: 'recordType', value: 'MX' },
      },
      required: {
        field: 'operation',
        value: 'create_dns_record',
        and: { field: 'recordType', value: 'MX' },
      },
    },
    {
      id: 'srvTarget',
      title: 'SRV Target',
      type: 'short-input',
      placeholder: 'Target hostname for the SRV record',
      condition: {
        field: 'operation',
        value: 'create_dns_record',
        and: { field: 'recordType', value: 'SRV' },
      },
      required: {
        field: 'operation',
        value: 'create_dns_record',
        and: { field: 'recordType', value: 'SRV' },
      },
    },
    {
      id: 'srvWeight',
      title: 'SRV Weight',
      type: 'short-input',
      placeholder: 'Weight for the SRV record',
      condition: {
        field: 'operation',
        value: 'create_dns_record',
        and: { field: 'recordType', value: 'SRV' },
      },
      required: {
        field: 'operation',
        value: 'create_dns_record',
        and: { field: 'recordType', value: 'SRV' },
      },
    },
    {
      id: 'srvPort',
      title: 'SRV Port',
      type: 'short-input',
      placeholder: 'Port for the SRV record',
      condition: {
        field: 'operation',
        value: 'create_dns_record',
        and: { field: 'recordType', value: 'SRV' },
      },
      required: {
        field: 'operation',
        value: 'create_dns_record',
        and: { field: 'recordType', value: 'SRV' },
      },
    },
    {
      id: 'srvPriority',
      title: 'SRV Priority',
      type: 'short-input',
      placeholder: 'Priority for the SRV record',
      condition: {
        field: 'operation',
        value: 'create_dns_record',
        and: { field: 'recordType', value: 'SRV' },
      },
      required: {
        field: 'operation',
        value: 'create_dns_record',
        and: { field: 'recordType', value: 'SRV' },
      },
    },
    {
      id: 'httpsTarget',
      title: 'HTTPS Target',
      type: 'short-input',
      placeholder: 'Target hostname for the HTTPS record',
      condition: {
        field: 'operation',
        value: 'create_dns_record',
        and: { field: 'recordType', value: 'HTTPS' },
      },
      required: {
        field: 'operation',
        value: 'create_dns_record',
        and: { field: 'recordType', value: 'HTTPS' },
      },
    },
    {
      id: 'httpsPriority',
      title: 'HTTPS Priority',
      type: 'short-input',
      placeholder: 'Priority for the HTTPS record',
      condition: {
        field: 'operation',
        value: 'create_dns_record',
        and: { field: 'recordType', value: 'HTTPS' },
      },
      required: {
        field: 'operation',
        value: 'create_dns_record',
        and: { field: 'recordType', value: 'HTTPS' },
      },
    },
    {
      id: 'httpsParams',
      title: 'HTTPS Params',
      type: 'short-input',
      placeholder: 'Optional service parameters (e.g., "alpn=h2,h3")',
      condition: {
        field: 'operation',
        value: 'create_dns_record',
        and: { field: 'recordType', value: 'HTTPS' },
      },
      mode: 'advanced',
    },
    {
      id: 'recordComment',
      title: 'Comment',
      type: 'short-input',
      placeholder: 'Context for this DNS record (max 500 chars)',
      condition: { field: 'operation', value: 'create_dns_record' },
      mode: 'advanced',
    },
    {
      id: 'recordId',
      title: 'Record ID',
      type: 'short-input',
      placeholder: 'DNS record ID',
      condition: { field: 'operation', value: ['delete_dns_record', 'update_dns_record'] },
      required: { field: 'operation', value: ['delete_dns_record', 'update_dns_record'] },
    },
    {
      id: 'updateRecordName',
      title: 'Record Name',
      type: 'short-input',
      placeholder: 'New subdomain (e.g., www) — leave blank to keep',
      condition: { field: 'operation', value: 'update_dns_record' },
    },
    {
      id: 'updateRecordType',
      title: 'Record Type',
      type: 'dropdown',
      options: [
        { label: 'Keep current', id: '' },
        { label: 'A', id: 'A' },
        { label: 'AAAA', id: 'AAAA' },
        { label: 'CNAME', id: 'CNAME' },
        { label: 'TXT', id: 'TXT' },
        { label: 'MX', id: 'MX' },
        { label: 'NS', id: 'NS' },
        { label: 'ALIAS', id: 'ALIAS' },
        { label: 'SRV', id: 'SRV' },
        { label: 'CAA', id: 'CAA' },
        { label: 'HTTPS', id: 'HTTPS' },
      ],
      condition: { field: 'operation', value: 'update_dns_record' },
    },
    {
      id: 'updateRecordValue',
      title: 'Value',
      type: 'short-input',
      placeholder:
        'New record value — leave blank to keep. Has no effect if the existing record is SRV or HTTPS; explicitly set Record Type to update those.',
      condition: {
        field: 'operation',
        value: 'update_dns_record',
        and: { field: 'updateRecordType', value: ['SRV', 'HTTPS'], not: true },
      },
    },
    {
      id: 'updateRecordTtl',
      title: 'TTL',
      type: 'short-input',
      placeholder: 'Time to live in seconds (60 to 2147483647)',
      condition: { field: 'operation', value: 'update_dns_record' },
      mode: 'advanced',
    },
    {
      id: 'updateRecordMxPriority',
      title: 'MX Priority',
      type: 'short-input',
      placeholder: 'Priority for MX records',
      condition: { field: 'operation', value: 'update_dns_record' },
      mode: 'advanced',
    },
    {
      id: 'updateSrvTarget',
      title: 'SRV Target',
      type: 'short-input',
      placeholder: 'Target hostname for the SRV record',
      condition: {
        field: 'operation',
        value: 'update_dns_record',
        and: { field: 'updateRecordType', value: 'SRV' },
      },
      required: {
        field: 'operation',
        value: 'update_dns_record',
        and: { field: 'updateRecordType', value: 'SRV' },
      },
    },
    {
      id: 'updateSrvWeight',
      title: 'SRV Weight',
      type: 'short-input',
      placeholder: 'Weight for the SRV record',
      condition: {
        field: 'operation',
        value: 'update_dns_record',
        and: { field: 'updateRecordType', value: 'SRV' },
      },
      required: {
        field: 'operation',
        value: 'update_dns_record',
        and: { field: 'updateRecordType', value: 'SRV' },
      },
    },
    {
      id: 'updateSrvPort',
      title: 'SRV Port',
      type: 'short-input',
      placeholder: 'Port for the SRV record',
      condition: {
        field: 'operation',
        value: 'update_dns_record',
        and: { field: 'updateRecordType', value: 'SRV' },
      },
      required: {
        field: 'operation',
        value: 'update_dns_record',
        and: { field: 'updateRecordType', value: 'SRV' },
      },
    },
    {
      id: 'updateSrvPriority',
      title: 'SRV Priority',
      type: 'short-input',
      placeholder: 'Priority for the SRV record',
      condition: {
        field: 'operation',
        value: 'update_dns_record',
        and: { field: 'updateRecordType', value: 'SRV' },
      },
      required: {
        field: 'operation',
        value: 'update_dns_record',
        and: { field: 'updateRecordType', value: 'SRV' },
      },
    },
    {
      id: 'updateHttpsTarget',
      title: 'HTTPS Target',
      type: 'short-input',
      placeholder: 'Target hostname for the HTTPS record',
      condition: {
        field: 'operation',
        value: 'update_dns_record',
        and: { field: 'updateRecordType', value: 'HTTPS' },
      },
      required: {
        field: 'operation',
        value: 'update_dns_record',
        and: { field: 'updateRecordType', value: 'HTTPS' },
      },
    },
    {
      id: 'updateHttpsPriority',
      title: 'HTTPS Priority',
      type: 'short-input',
      placeholder: 'Priority for the HTTPS record',
      condition: {
        field: 'operation',
        value: 'update_dns_record',
        and: { field: 'updateRecordType', value: 'HTTPS' },
      },
      required: {
        field: 'operation',
        value: 'update_dns_record',
        and: { field: 'updateRecordType', value: 'HTTPS' },
      },
    },
    {
      id: 'updateHttpsParams',
      title: 'HTTPS Params',
      type: 'short-input',
      placeholder: 'Optional service parameters (e.g., "alpn=h2,h3")',
      condition: {
        field: 'operation',
        value: 'update_dns_record',
        and: { field: 'updateRecordType', value: 'HTTPS' },
      },
      mode: 'advanced',
    },
    {
      id: 'updateRecordComment',
      title: 'Comment',
      type: 'short-input',
      placeholder: 'Context for this DNS record (max 500 chars)',
      condition: { field: 'operation', value: 'update_dns_record' },
      mode: 'advanced',
    },

    {
      id: 'aliasId',
      title: 'Alias ID',
      type: 'short-input',
      placeholder: 'Alias ID or hostname',
      condition: { field: 'operation', value: ['get_alias', 'delete_alias'] },
      required: { field: 'operation', value: ['get_alias', 'delete_alias'] },
    },
    {
      id: 'aliasDeploymentId',
      title: 'Deployment ID',
      type: 'short-input',
      placeholder: 'Deployment ID to assign alias to',
      condition: { field: 'operation', value: 'create_alias' },
      required: { field: 'operation', value: 'create_alias' },
    },
    {
      id: 'aliasName',
      title: 'Alias',
      type: 'short-input',
      placeholder: 'Domain or subdomain to assign (e.g., my-app.vercel.app)',
      condition: { field: 'operation', value: 'create_alias' },
      required: { field: 'operation', value: 'create_alias' },
    },
    {
      id: 'aliasRedirect',
      title: 'Redirect To',
      type: 'short-input',
      placeholder: 'Hostname to 307-redirect the alias to (optional)',
      condition: { field: 'operation', value: 'create_alias' },
      mode: 'advanced',
    },

    {
      id: 'edgeConfigId',
      title: 'Edge Config ID',
      type: 'short-input',
      placeholder: 'Edge Config ID',
      condition: {
        field: 'operation',
        value: [
          'get_edge_config',
          'get_edge_config_items',
          'get_edge_config_item',
          'update_edge_config_items',
          'delete_edge_config',
        ],
      },
      required: {
        field: 'operation',
        value: [
          'get_edge_config',
          'get_edge_config_items',
          'get_edge_config_item',
          'update_edge_config_items',
          'delete_edge_config',
        ],
      },
    },
    {
      id: 'edgeConfigItemKey',
      title: 'Item Key',
      type: 'short-input',
      placeholder: 'Key of the item to read',
      condition: { field: 'operation', value: 'get_edge_config_item' },
      required: { field: 'operation', value: 'get_edge_config_item' },
    },
    {
      id: 'edgeConfigSlug',
      title: 'Slug',
      type: 'short-input',
      placeholder: 'Name/slug for the Edge Config',
      condition: { field: 'operation', value: 'create_edge_config' },
      required: { field: 'operation', value: 'create_edge_config' },
    },
    {
      id: 'edgeConfigItems',
      title: 'Items',
      type: 'code',
      placeholder: '[{"operation":"upsert","key":"my-key","value":"my-value"}]',
      condition: { field: 'operation', value: 'update_edge_config_items' },
      required: { field: 'operation', value: 'update_edge_config_items' },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JSON array of Vercel Edge Config item operations from the user\'s description. Each item: {"operation":"create|update|upsert|delete","key":"<key>","value":<any JSON>}; delete needs only operation and key; keys use letters, digits, _ and -. Return ONLY the JSON array.',
        placeholder: 'Describe the items to change...',
        generationType: 'json-array',
      },
    },

    {
      id: 'webhookUrl',
      title: 'Webhook URL',
      type: 'short-input',
      placeholder: 'https://example.com/webhook',
      condition: { field: 'operation', value: 'create_webhook' },
      required: { field: 'operation', value: 'create_webhook' },
    },
    {
      id: 'webhookEvents',
      title: 'Events',
      type: 'short-input',
      placeholder: 'deployment.created,deployment.succeeded',
      condition: { field: 'operation', value: 'create_webhook' },
      required: { field: 'operation', value: 'create_webhook' },
    },
    {
      id: 'webhookProjectIds',
      title: 'Project IDs',
      type: 'short-input',
      placeholder: 'Comma-separated project IDs (optional)',
      condition: { field: 'operation', value: 'create_webhook' },
      mode: 'advanced',
    },
    {
      id: 'webhookId',
      title: 'Webhook ID',
      type: 'short-input',
      placeholder: 'Webhook ID',
      condition: { field: 'operation', value: ['delete_webhook', 'get_webhook'] },
      required: { field: 'operation', value: ['delete_webhook', 'get_webhook'] },
    },

    {
      id: 'checkDeploymentId',
      title: 'Deployment ID',
      type: 'short-input',
      placeholder: 'Deployment ID',
      condition: {
        field: 'operation',
        value: ['create_check', 'get_check', 'list_checks', 'update_check', 'rerequest_check'],
      },
      required: {
        field: 'operation',
        value: ['create_check', 'get_check', 'list_checks', 'update_check', 'rerequest_check'],
      },
    },
    {
      id: 'checkId',
      title: 'Check ID',
      type: 'short-input',
      placeholder: 'Check ID',
      condition: {
        field: 'operation',
        value: ['get_check', 'update_check', 'rerequest_check'],
      },
      required: {
        field: 'operation',
        value: ['get_check', 'update_check', 'rerequest_check'],
      },
    },
    {
      id: 'checkName',
      title: 'Check Name',
      type: 'short-input',
      placeholder: 'Name of the check (max 100 chars)',
      condition: { field: 'operation', value: ['create_check', 'update_check'] },
      required: { field: 'operation', value: 'create_check' },
    },
    {
      id: 'checkBlocking',
      title: 'Blocking',
      type: 'dropdown',
      options: [
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      condition: { field: 'operation', value: 'create_check' },
      required: { field: 'operation', value: 'create_check' },
    },
    {
      id: 'checkPath',
      title: 'Path',
      type: 'short-input',
      placeholder: 'Page path being checked (optional)',
      condition: { field: 'operation', value: ['create_check', 'update_check'] },
      mode: 'advanced',
    },
    {
      id: 'checkDetailsUrl',
      title: 'Details URL',
      type: 'short-input',
      placeholder: 'URL for more details (optional)',
      condition: { field: 'operation', value: ['create_check', 'update_check'] },
      mode: 'advanced',
    },
    {
      id: 'checkStatus',
      title: 'Status',
      type: 'dropdown',
      options: [
        NO_CHANGE_OPTION,
        { label: 'Running', id: 'running' },
        { label: 'Completed', id: 'completed' },
      ],
      condition: { field: 'operation', value: 'update_check' },
    },
    {
      id: 'checkConclusion',
      title: 'Conclusion',
      type: 'dropdown',
      options: [
        NO_CHANGE_OPTION,
        { label: 'Succeeded', id: 'succeeded' },
        { label: 'Failed', id: 'failed' },
        { label: 'Canceled', id: 'canceled' },
        { label: 'Neutral', id: 'neutral' },
        { label: 'Skipped', id: 'skipped' },
      ],
      condition: { field: 'operation', value: 'update_check' },
    },
    {
      id: 'checkExternalId',
      title: 'External ID',
      type: 'short-input',
      placeholder: 'External identifier for the check (optional)',
      condition: { field: 'operation', value: ['create_check', 'update_check'] },
      mode: 'advanced',
    },
    {
      id: 'checkRerequestable',
      title: 'Rerequestable',
      type: 'dropdown',
      options: [
        { label: 'No', id: '' },
        { label: 'Yes', id: 'true' },
      ],
      condition: { field: 'operation', value: 'create_check' },
      mode: 'advanced',
    },
    {
      id: 'checkOutput',
      title: 'Output',
      type: 'code',
      placeholder: '{"metrics":{"FCP":{"value":1200,"source":"web-vitals"}}}',
      condition: { field: 'operation', value: 'update_check' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a Vercel check output JSON object from the user\'s description, with a "metrics" object that must include FCP, LCP, CLS, and TBT and may include virtualExperienceScore, each as {"value":<number>,"previousValue":<number, optional>,"source":"web-vitals"}. Return ONLY the JSON object.',
        placeholder: 'Describe the check results...',
        generationType: 'json-object',
      },
    },
    {
      id: 'checkAutoUpdate',
      title: 'Auto Update',
      type: 'dropdown',
      options: [
        { label: 'No', id: '' },
        { label: 'Yes', id: 'true' },
      ],
      condition: { field: 'operation', value: 'rerequest_check' },
      mode: 'advanced',
    },

    {
      id: 'teamIdParam',
      title: 'Team ID',
      type: 'short-input',
      placeholder: 'Team ID',
      condition: {
        field: 'operation',
        value: [
          'get_team',
          'list_team_members',
          'invite_team_member',
          'update_team_member',
          'remove_team_member',
        ],
      },
      required: {
        field: 'operation',
        value: [
          'get_team',
          'list_team_members',
          'invite_team_member',
          'update_team_member',
          'remove_team_member',
        ],
      },
    },
    {
      id: 'memberEmail',
      title: 'Email',
      type: 'short-input',
      placeholder: 'Email address to invite',
      condition: { field: 'operation', value: 'invite_team_member' },
      required: { field: 'operation', value: 'invite_team_member' },
    },
    {
      id: 'memberUid',
      title: 'Member User ID',
      type: 'short-input',
      placeholder: 'User ID of the team member',
      condition: { field: 'operation', value: ['update_team_member', 'remove_team_member'] },
      required: { field: 'operation', value: ['update_team_member', 'remove_team_member'] },
    },
    {
      id: 'teamMemberRole',
      title: 'Role',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: noChangeOptionsUnless(
        ['invite_team_member'],
        [
          { label: 'Viewer', id: 'VIEWER' },
          { label: 'Member', id: 'MEMBER' },
          { label: 'Developer', id: 'DEVELOPER' },
          { label: 'Contributor', id: 'CONTRIBUTOR' },
          { label: 'Billing', id: 'BILLING' },
          { label: 'Security', id: 'SECURITY' },
          { label: 'Owner', id: 'OWNER' },
        ]
      ),
      condition: { field: 'operation', value: ['invite_team_member', 'update_team_member'] },
    },
    {
      id: 'memberProjects',
      title: 'Project Roles',
      type: 'code',
      placeholder: '[{"projectId":"prj_123","role":"PROJECT_DEVELOPER"}]',
      condition: { field: 'operation', value: ['invite_team_member', 'update_team_member'] },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JSON array of Vercel project roles from the user\'s description. Each item: {"projectId":"<project ID>","role":"ADMIN|PROJECT_VIEWER|PROJECT_DEVELOPER"}; PROJECT_GUEST is allowed only when inviting. Return ONLY the JSON array.',
        placeholder: 'Describe the project access to grant...',
        generationType: 'json-array',
      },
    },
    {
      id: 'memberConfirmed',
      title: 'Approve Access Request',
      type: 'switch',
      condition: { field: 'operation', value: 'update_team_member' },
      mode: 'advanced',
    },
    {
      id: 'memberRole',
      title: 'Role Filter',
      type: 'dropdown',
      options: [
        { label: 'All', id: '' },
        { label: 'Owner', id: 'OWNER' },
        { label: 'Member', id: 'MEMBER' },
        { label: 'Developer', id: 'DEVELOPER' },
        { label: 'Viewer', id: 'VIEWER' },
        { label: 'Billing', id: 'BILLING' },
        { label: 'Security', id: 'SECURITY' },
        { label: 'Contributor', id: 'CONTRIBUTOR' },
      ],
      condition: { field: 'operation', value: 'list_team_members' },
      mode: 'advanced',
    },
    {
      id: 'teamMembersLimit',
      title: 'Limit',
      type: 'short-input',
      placeholder: 'Maximum number of members to return (optional)',
      condition: { field: 'operation', value: 'list_team_members' },
      mode: 'advanced',
    },
    {
      id: 'teamMembersSince',
      title: 'Since',
      type: 'short-input',
      placeholder: 'Only members added since this timestamp, in ms (optional)',
      condition: { field: 'operation', value: 'list_team_members' },
      mode: 'advanced',
      wandConfig: EPOCH_MS_WAND,
    },
    {
      id: 'teamMembersUntil',
      title: 'Until',
      type: 'short-input',
      placeholder: 'Only members added until this timestamp, in ms (optional)',
      condition: { field: 'operation', value: 'list_team_members' },
      mode: 'advanced',
      wandConfig: EPOCH_MS_WAND,
    },
    {
      id: 'teamMembersSearch',
      title: 'Search',
      type: 'short-input',
      placeholder: 'Search members by name, username, or email (optional)',
      condition: { field: 'operation', value: 'list_team_members' },
      mode: 'advanced',
    },
    {
      id: 'teamsLimit',
      title: 'Limit',
      type: 'short-input',
      placeholder: 'Maximum number of teams to return (optional)',
      condition: { field: 'operation', value: 'list_teams' },
      mode: 'advanced',
    },
    {
      id: 'teamsSince',
      title: 'Since',
      type: 'short-input',
      placeholder: 'Only teams created since this timestamp, in ms (optional)',
      condition: { field: 'operation', value: 'list_teams' },
      mode: 'advanced',
      wandConfig: EPOCH_MS_WAND,
    },
    {
      id: 'teamsUntil',
      title: 'Until',
      type: 'short-input',
      placeholder: 'Only teams created until this timestamp, in ms (optional)',
      condition: { field: 'operation', value: 'list_teams' },
      mode: 'advanced',
      wandConfig: EPOCH_MS_WAND,
    },
    {
      id: 'activityTypes',
      title: 'Event Types',
      type: 'short-input',
      placeholder: 'Comma-separated types, e.g. deployment,project-created (optional)',
      condition: { field: 'operation', value: 'list_events' },
      mode: 'advanced',
    },
    {
      id: 'activityProjectIds',
      title: 'Project IDs',
      type: 'short-input',
      placeholder: 'Comma-separated project IDs (optional)',
      condition: { field: 'operation', value: 'list_events' },
      mode: 'advanced',
    },
    {
      id: 'activityPrincipalId',
      title: 'User ID',
      type: 'short-input',
      placeholder: 'Only events by this user in the team (optional)',
      condition: { field: 'operation', value: 'list_events' },
      mode: 'advanced',
    },
    {
      id: 'activityLimit',
      title: 'Limit',
      type: 'short-input',
      placeholder: 'Maximum number of events to return (optional)',
      condition: { field: 'operation', value: 'list_events' },
      mode: 'advanced',
    },
    {
      id: 'activitySince',
      title: 'Since',
      type: 'short-input',
      placeholder: 'Only events after this timestamp, in ms (optional)',
      condition: { field: 'operation', value: 'list_events' },
      mode: 'advanced',
      wandConfig: EPOCH_MS_WAND,
    },

    {
      id: 'teamId',
      title: 'Team ID (Scope)',
      type: 'short-input',
      placeholder: 'Team ID to scope request (optional)',
      condition: {
        field: 'operation',
        value: [
          'get_team',
          'list_team_members',
          'invite_team_member',
          'update_team_member',
          'remove_team_member',
          'get_user',
          'list_teams',
        ],
        not: true,
      },
      mode: 'advanced',
    },
    {
      id: 'teamSlug',
      title: 'Team Slug (Scope)',
      type: 'short-input',
      placeholder: 'Team slug to scope request, alternative to Team ID (optional)',
      condition: {
        field: 'operation',
        value: [
          'add_project_domain',
          'create_env_var',
          'create_project',
          'delete_env_var',
          'delete_project',
          'get_env_vars',
          'get_project',
          'list_project_domains',
          'list_projects',
          'pause_project',
          'remove_project_domain',
          'unpause_project',
          'update_env_var',
          'update_project_domain',
          'update_project',
          'verify_project_domain',
          'create_deployment',
          'get_deployment',
          'list_deployments',
          'cancel_deployment',
          'delete_deployment',
          'promote_deployment',
          'get_deployment_events',
          'list_deployment_files',
          'rollback_deployment',
          'list_deployment_aliases',
          'get_project_domain',
          'get_env_var',
          'list_events',
          'create_check',
          'get_check',
          'list_checks',
          'update_check',
          'rerequest_check',
          'list_domains',
          'get_domain',
          'add_domain',
          'delete_domain',
          'get_domain_config',
          'list_dns_records',
          'create_dns_record',
          'update_dns_record',
          'delete_dns_record',
          'list_aliases',
          'get_alias',
          'create_alias',
          'delete_alias',
        ],
      },
      mode: 'advanced',
    },

    ...getTrigger('vercel_deployment_created').subBlocks,
    ...getTrigger('vercel_deployment_ready').subBlocks,
    ...getTrigger('vercel_deployment_error').subBlocks,
    ...getTrigger('vercel_deployment_canceled').subBlocks,
    ...getTrigger('vercel_project_created').subBlocks,
    ...getTrigger('vercel_project_removed').subBlocks,
    ...getTrigger('vercel_domain_created').subBlocks,
    ...getTrigger('vercel_webhook').subBlocks,
  ],
  tools: {
    access: [
      'vercel_list_deployments',
      'vercel_get_deployment',
      'vercel_create_deployment',
      'vercel_cancel_deployment',
      'vercel_delete_deployment',
      'vercel_get_deployment_events',
      'vercel_list_deployment_files',
      'vercel_promote_deployment',
      'vercel_rollback_deployment',
      'vercel_list_deployment_aliases',
      'vercel_list_projects',
      'vercel_get_project',
      'vercel_create_project',
      'vercel_update_project',
      'vercel_delete_project',
      'vercel_pause_project',
      'vercel_unpause_project',
      'vercel_list_project_domains',
      'vercel_get_project_domain',
      'vercel_add_project_domain',
      'vercel_remove_project_domain',
      'vercel_update_project_domain',
      'vercel_verify_project_domain',
      'vercel_get_env_vars',
      'vercel_get_env_var',
      'vercel_create_env_var',
      'vercel_update_env_var',
      'vercel_delete_env_var',
      'vercel_list_domains',
      'vercel_get_domain',
      'vercel_add_domain',
      'vercel_delete_domain',
      'vercel_get_domain_config',
      'vercel_list_dns_records',
      'vercel_create_dns_record',
      'vercel_update_dns_record',
      'vercel_delete_dns_record',
      'vercel_list_aliases',
      'vercel_get_alias',
      'vercel_create_alias',
      'vercel_delete_alias',
      'vercel_list_edge_configs',
      'vercel_get_edge_config',
      'vercel_create_edge_config',
      'vercel_get_edge_config_items',
      'vercel_get_edge_config_item',
      'vercel_update_edge_config_items',
      'vercel_delete_edge_config',
      'vercel_list_webhooks',
      'vercel_get_webhook',
      'vercel_create_webhook',
      'vercel_delete_webhook',
      'vercel_create_check',
      'vercel_get_check',
      'vercel_list_checks',
      'vercel_update_check',
      'vercel_rerequest_check',
      'vercel_list_teams',
      'vercel_get_team',
      'vercel_list_team_members',
      'vercel_invite_team_member',
      'vercel_update_team_member',
      'vercel_remove_team_member',
      'vercel_get_user',
      'vercel_list_events',
    ],
    config: {
      tool: (params) => `vercel_${params.operation}`,
      params: (params, context) => {
        const {
          apiKey,
          deploymentsProjectId,
          deploymentsApp,
          deploymentsSince,
          deploymentsUntil,
          deploymentsLimit,
          deploymentsBranch,
          deploymentsSha,
          deploymentsRollbackCandidate,
          rollbackDescription,
          deploymentCustomEnvironment,
          deploymentWithLatestCommit,
          deploymentMeta,
          deploymentProjectSettings,
          projectsRepo,
          projectDomainsTarget,
          projectDomainsVerified,
          projectDomainCustomEnvironmentId,
          removeRedirects,
          domainConfigProjectId,
          pageUntil,
          envUpsert,
          edgeConfigItemKey,
          memberEmail,
          memberUid,
          teamMemberRole,
          memberProjects,
          memberConfirmed,
          activityTypes,
          activityProjectIds,
          activityPrincipalId,
          activityLimit,
          activitySince,
          redeployId,
          deployTarget,
          deploymentGitSource,
          deploymentForceNew,
          withGitRepoInfo,
          eventsDirection,
          eventsLimit,
          eventsSince,
          eventsUntil,
          projectName,
          updateProjectName,
          domainName,
          dnsRecordsLimit,
          projectDomainsLimit,
          envKey,
          envValue,
          envTarget,
          envType,
          envGitBranch,
          envComment,
          envVarsDecrypt,
          envVarsGitBranch,
          projectsFrom,
          teamSlug,
          recordName,
          recordType,
          recordValue,
          recordId,
          recordMxPriority,
          srvTarget,
          srvWeight,
          srvPort,
          srvPriority,
          httpsTarget,
          httpsPriority,
          httpsParams,
          recordComment,
          updateRecordName,
          updateRecordType,
          updateRecordValue,
          updateRecordTtl,
          updateRecordMxPriority,
          updateSrvTarget,
          updateSrvWeight,
          updateSrvPort,
          updateSrvPriority,
          updateHttpsTarget,
          updateHttpsPriority,
          updateHttpsParams,
          updateRecordComment,
          updateDomainRedirect,
          updateDomainRedirectStatusCode,
          updateDomainGitBranch,
          aliasId,
          aliasDeploymentId,
          aliasName,
          aliasRedirect,
          edgeConfigId,
          edgeConfigSlug,
          edgeConfigItems,
          webhookId,
          webhookUrl,
          webhookEvents,
          webhookProjectIds,
          checkDeploymentId,
          checkId,
          checkName,
          checkBlocking,
          checkPath,
          checkDetailsUrl,
          checkStatus,
          checkConclusion,
          checkExternalId,
          checkRerequestable,
          checkOutput,
          checkAutoUpdate,
          teamIdParam,
          memberRole,
          teamMembersLimit,
          teamMembersSince,
          teamMembersUntil,
          teamMembersSearch,
          teamsLimit,
          teamsSince,
          teamsUntil,
          ...rest
        } = params

        const base = { ...rest, apiKey, ...(teamSlug ? { slug: teamSlug } : {}) }

        /** An opt-in flag: sent only when on, since off is the API default. */
        const switchedOn = (dedicated: unknown, modelArg: unknown) =>
          parseOptionalBooleanInput(blockFieldOrToolArg(context, dedicated, modelArg)) === true
            ? true
            : undefined

        switch (mapperOperation(params, context)) {
          case 'list_deployments':
            return {
              ...base,
              projectId:
                blockFieldOrToolArg(context, deploymentsProjectId, rest.projectId) || undefined,
              ...(deploymentsApp ? { app: deploymentsApp } : {}),
              ...(deploymentsSince ? { since: Number(deploymentsSince) } : {}),
              ...(deploymentsUntil ? { until: Number(deploymentsUntil) } : {}),
              ...(deploymentsLimit ? { limit: Number(deploymentsLimit) } : {}),
              ...(deploymentsBranch ? { branch: deploymentsBranch } : {}),
              ...(deploymentsSha ? { sha: deploymentsSha } : {}),
              rollbackCandidate: parseOptionalBooleanInput(
                blockFieldOrToolArg(context, deploymentsRollbackCandidate, rest.rollbackCandidate)
              ),
            }
          case 'rollback_deployment':
            return {
              ...base,
              description:
                blockFieldOrToolArg(context, rollbackDescription, rest.description) || undefined,
            }
          case 'get_deployment':
            return { ...base, ...(withGitRepoInfo ? { withGitRepoInfo } : {}) }
          case 'get_deployment_events':
            return {
              ...base,
              ...(eventsDirection ? { direction: eventsDirection } : {}),
              ...(eventsLimit ? { limit: Number(eventsLimit) } : {}),
              ...(eventsSince ? { since: Number(eventsSince) } : {}),
              ...(eventsUntil ? { until: Number(eventsUntil) } : {}),
            }
          case 'create_deployment':
            return {
              ...base,
              deploymentId:
                blockFieldOrToolArg(context, redeployId, rest.deploymentId) || undefined,
              target: blockFieldOrToolArg(context, deployTarget, rest.target) || undefined,
              ...(deploymentGitSource ? { gitSource: deploymentGitSource } : {}),
              ...(deploymentForceNew ? { forceNew: deploymentForceNew } : {}),
              customEnvironmentSlugOrId:
                blockFieldOrToolArg(
                  context,
                  deploymentCustomEnvironment,
                  rest.customEnvironmentSlugOrId
                ) || undefined,
              withLatestCommit: switchedOn(deploymentWithLatestCommit, rest.withLatestCommit),
              meta: blockFieldOrToolArg(context, deploymentMeta, rest.meta) || undefined,
              projectSettings:
                blockFieldOrToolArg(context, deploymentProjectSettings, rest.projectSettings) ||
                undefined,
            }
          case 'create_project':
            return { ...base, name: blockFieldOrToolArg(context, projectName, rest.name) }
          case 'update_project':
            return {
              ...base,
              name: blockFieldOrToolArg(context, updateProjectName, rest.name) || undefined,
            }
          case 'list_projects':
            return {
              ...base,
              ...(projectsFrom ? { from: projectsFrom } : {}),
              repo: blockFieldOrToolArg(context, projectsRepo, rest.repo) || undefined,
            }
          case 'add_project_domain':
            return {
              ...base,
              domain: blockFieldOrToolArg(context, domainName, rest.domain),
              ...(updateDomainRedirect ? { redirect: updateDomainRedirect } : {}),
              ...(updateDomainRedirectStatusCode
                ? { redirectStatusCode: Number(updateDomainRedirectStatusCode) }
                : {}),
              ...(updateDomainGitBranch ? { gitBranch: updateDomainGitBranch } : {}),
              customEnvironmentId:
                blockFieldOrToolArg(
                  context,
                  projectDomainCustomEnvironmentId,
                  rest.customEnvironmentId
                ) || undefined,
            }
          case 'remove_project_domain':
            return {
              ...base,
              domain: blockFieldOrToolArg(context, domainName, rest.domain),
              removeRedirects: switchedOn(removeRedirects, rest.removeRedirects),
            }
          case 'get_project_domain':
          case 'verify_project_domain':
            return { ...base, domain: blockFieldOrToolArg(context, domainName, rest.domain) }
          case 'update_project_domain':
            return {
              ...base,
              domain: blockFieldOrToolArg(context, domainName, rest.domain),
              ...(updateDomainRedirect ? { redirect: updateDomainRedirect } : {}),
              ...(updateDomainRedirectStatusCode
                ? { redirectStatusCode: Number(updateDomainRedirectStatusCode) }
                : {}),
              ...(updateDomainGitBranch ? { gitBranch: updateDomainGitBranch } : {}),
            }
          case 'get_domain':
          case 'delete_domain':
            return { ...base, domain: blockFieldOrToolArg(context, domainName, rest.domain) }
          case 'get_domain_config':
            return {
              ...base,
              domain: blockFieldOrToolArg(context, domainName, rest.domain),
              projectIdOrName:
                blockFieldOrToolArg(context, domainConfigProjectId, rest.projectIdOrName) ||
                undefined,
            }
          case 'list_domains':
          case 'list_aliases':
            return { ...base, ...(pageUntil ? { until: Number(pageUntil) } : {}) }
          case 'add_domain':
            return { ...base, name: blockFieldOrToolArg(context, domainName, rest.name) }
          case 'list_dns_records':
            return {
              ...base,
              domain: blockFieldOrToolArg(context, domainName, rest.domain),
              ...(dnsRecordsLimit ? { limit: Number(dnsRecordsLimit) } : {}),
              ...(pageUntil ? { until: Number(pageUntil) } : {}),
            }
          case 'list_project_domains':
            return {
              ...base,
              ...(projectDomainsLimit ? { limit: Number(projectDomainsLimit) } : {}),
              target: blockFieldOrToolArg(context, projectDomainsTarget, rest.target) || undefined,
              verified: parseOptionalBooleanInput(
                blockFieldOrToolArg(context, projectDomainsVerified, rest.verified)
              ),
              ...(pageUntil ? { until: Number(pageUntil) } : {}),
            }
          case 'create_dns_record':
            return {
              ...base,
              domain: blockFieldOrToolArg(context, domainName, rest.domain),
              recordName,
              recordType,
              ...(recordValue ? { value: recordValue } : {}),
              ...(recordMxPriority !== '' && recordMxPriority != null
                ? { mxPriority: Number(recordMxPriority) }
                : {}),
              ...(srvTarget ? { srvTarget } : {}),
              ...(srvWeight !== '' && srvWeight != null ? { srvWeight: Number(srvWeight) } : {}),
              ...(srvPort !== '' && srvPort != null ? { srvPort: Number(srvPort) } : {}),
              ...(srvPriority !== '' && srvPriority != null
                ? { srvPriority: Number(srvPriority) }
                : {}),
              ...(httpsTarget ? { httpsTarget } : {}),
              ...(httpsPriority !== '' && httpsPriority != null
                ? { httpsPriority: Number(httpsPriority) }
                : {}),
              ...(httpsParams ? { httpsParams } : {}),
              ...(recordComment ? { comment: recordComment } : {}),
            }
          case 'delete_dns_record':
            return {
              ...base,
              domain: blockFieldOrToolArg(context, domainName, rest.domain),
              recordId,
            }
          case 'update_dns_record':
            return {
              ...base,
              recordId,
              name: blockFieldOrToolArg(context, updateRecordName, rest.name) || undefined,
              ...(updateRecordType ? { type: updateRecordType } : {}),
              ...(updateRecordValue ? { value: updateRecordValue } : {}),
              ...(updateRecordTtl ? { ttl: updateRecordTtl } : {}),
              ...(updateRecordMxPriority !== '' && updateRecordMxPriority != null
                ? { mxPriority: updateRecordMxPriority }
                : {}),
              ...(updateSrvTarget ? { srvTarget: updateSrvTarget } : {}),
              ...(updateSrvWeight !== '' && updateSrvWeight != null
                ? { srvWeight: Number(updateSrvWeight) }
                : {}),
              ...(updateSrvPort !== '' && updateSrvPort != null
                ? { srvPort: Number(updateSrvPort) }
                : {}),
              ...(updateSrvPriority !== '' && updateSrvPriority != null
                ? { srvPriority: Number(updateSrvPriority) }
                : {}),
              ...(updateHttpsTarget ? { httpsTarget: updateHttpsTarget } : {}),
              ...(updateHttpsPriority !== '' && updateHttpsPriority != null
                ? { httpsPriority: Number(updateHttpsPriority) }
                : {}),
              ...(updateHttpsParams ? { httpsParams: updateHttpsParams } : {}),
              ...(updateRecordComment ? { comment: updateRecordComment } : {}),
            }
          case 'get_env_vars':
            return {
              ...base,
              ...(envVarsDecrypt ? { decrypt: envVarsDecrypt === 'true' } : {}),
              ...(envVarsGitBranch ? { gitBranch: envVarsGitBranch } : {}),
            }
          case 'create_env_var':
            return {
              ...base,
              key: blockFieldOrToolArg(context, envKey, rest.key),
              value: blockFieldOrToolArg(context, envValue, rest.value),
              target: blockFieldOrToolArg(context, envTarget, rest.target),
              type: blockFieldOrToolArg(context, envType, rest.type),
              ...(envGitBranch ? { gitBranch: envGitBranch } : {}),
              ...(envComment ? { comment: envComment } : {}),
              upsert: switchedOn(envUpsert, rest.upsert),
            }
          case 'update_env_var':
            return {
              ...base,
              ...(envKey ? { key: envKey } : {}),
              ...(envValue ? { value: envValue } : {}),
              target: blockFieldOrToolArg(context, envTarget, rest.target) || undefined,
              ...(envType ? { type: envType } : {}),
              ...(envGitBranch ? { gitBranch: envGitBranch } : {}),
              ...(envComment ? { comment: envComment } : {}),
            }
          case 'get_alias':
          case 'delete_alias':
            return { ...base, aliasId }
          case 'create_alias':
            return {
              ...base,
              deploymentId: blockFieldOrToolArg(context, aliasDeploymentId, rest.deploymentId),
              alias: blockFieldOrToolArg(context, aliasName, rest.alias),
              ...(aliasRedirect ? { redirect: aliasRedirect } : {}),
            }
          case 'get_edge_config':
          case 'get_edge_config_items':
          case 'delete_edge_config':
            return { ...base, edgeConfigId }
          case 'get_edge_config_item':
            return {
              ...base,
              edgeConfigId,
              itemKey: blockFieldOrToolArg(context, edgeConfigItemKey, rest.itemKey),
            }
          case 'create_edge_config':
            return { ...base, slug: blockFieldOrToolArg(context, edgeConfigSlug, rest.slug) }
          case 'update_edge_config_items':
            return {
              ...base,
              edgeConfigId,
              items: blockFieldOrToolArg(context, edgeConfigItems, rest.items),
            }
          case 'create_webhook':
            return {
              ...base,
              url: blockFieldOrToolArg(context, webhookUrl, rest.url),
              events: blockFieldOrToolArg(context, webhookEvents, rest.events),
              ...(webhookProjectIds ? { projectIds: webhookProjectIds } : {}),
            }
          case 'delete_webhook':
          case 'get_webhook':
            return { ...base, webhookId }
          case 'create_check':
            return {
              ...base,
              deploymentId: blockFieldOrToolArg(context, checkDeploymentId, rest.deploymentId),
              name: blockFieldOrToolArg(context, checkName, rest.name),
              blocking:
                isToolCall(context) && !checkBlocking
                  ? (parseOptionalBooleanInput(rest.blocking) ?? false)
                  : checkBlocking === 'true',
              ...(checkPath ? { path: checkPath } : {}),
              ...(checkDetailsUrl ? { detailsUrl: checkDetailsUrl } : {}),
              ...(checkExternalId ? { externalId: checkExternalId } : {}),
              ...(checkRerequestable ? { rerequestable: checkRerequestable === 'true' } : {}),
            }
          case 'get_check':
            return {
              ...base,
              deploymentId: blockFieldOrToolArg(context, checkDeploymentId, rest.deploymentId),
              checkId,
            }
          case 'rerequest_check':
            return {
              ...base,
              deploymentId: blockFieldOrToolArg(context, checkDeploymentId, rest.deploymentId),
              checkId,
              ...(checkAutoUpdate ? { autoUpdate: checkAutoUpdate === 'true' } : {}),
            }
          case 'list_checks':
            return {
              ...base,
              deploymentId: blockFieldOrToolArg(context, checkDeploymentId, rest.deploymentId),
            }
          case 'update_check':
            return {
              ...base,
              deploymentId: blockFieldOrToolArg(context, checkDeploymentId, rest.deploymentId),
              checkId,
              name: blockFieldOrToolArg(context, checkName, rest.name) || undefined,
              ...(checkStatus ? { status: checkStatus } : {}),
              ...(checkConclusion ? { conclusion: checkConclusion } : {}),
              ...(checkPath ? { path: checkPath } : {}),
              ...(checkDetailsUrl ? { detailsUrl: checkDetailsUrl } : {}),
              ...(checkExternalId ? { externalId: checkExternalId } : {}),
              ...(checkOutput ? { output: checkOutput } : {}),
            }
          case 'get_team':
            return { ...base, teamId: blockFieldOrToolArg(context, teamIdParam, rest.teamId) }
          case 'list_team_members':
            return {
              ...base,
              teamId: blockFieldOrToolArg(context, teamIdParam, rest.teamId),
              ...(memberRole ? { role: memberRole } : {}),
              ...(teamMembersLimit ? { limit: Number(teamMembersLimit) } : {}),
              ...(teamMembersSince ? { since: Number(teamMembersSince) } : {}),
              ...(teamMembersUntil ? { until: Number(teamMembersUntil) } : {}),
              search: blockFieldOrToolArg(context, teamMembersSearch, rest.search) || undefined,
            }
          case 'invite_team_member':
            return {
              ...base,
              teamId: blockFieldOrToolArg(context, teamIdParam, rest.teamId),
              email: blockFieldOrToolArg(context, memberEmail, rest.email),
              role: blockFieldOrToolArg(context, teamMemberRole, rest.role) || undefined,
              projects: blockFieldOrToolArg(context, memberProjects, rest.projects) || undefined,
            }
          case 'update_team_member':
            return {
              ...base,
              teamId: blockFieldOrToolArg(context, teamIdParam, rest.teamId),
              uid: blockFieldOrToolArg(context, memberUid, rest.uid),
              role: blockFieldOrToolArg(context, teamMemberRole, rest.role) || undefined,
              projects: blockFieldOrToolArg(context, memberProjects, rest.projects) || undefined,
              confirmed: switchedOn(memberConfirmed, rest.confirmed),
            }
          case 'remove_team_member':
            return {
              ...base,
              teamId: blockFieldOrToolArg(context, teamIdParam, rest.teamId),
              uid: blockFieldOrToolArg(context, memberUid, rest.uid),
            }
          case 'list_events':
            return {
              ...base,
              types: blockFieldOrToolArg(context, activityTypes, rest.types) || undefined,
              projectIds:
                blockFieldOrToolArg(context, activityProjectIds, rest.projectIds) || undefined,
              principalId:
                blockFieldOrToolArg(context, activityPrincipalId, rest.principalId) || undefined,
              ...(activityLimit ? { limit: Number(activityLimit) } : {}),
              ...(activitySince ? { since: Number(activitySince) } : {}),
              ...(pageUntil ? { until: Number(pageUntil) } : {}),
            }
          case 'list_teams':
            return {
              ...base,
              ...(teamsLimit ? { limit: Number(teamsLimit) } : {}),
              ...(teamsSince ? { since: Number(teamsSince) } : {}),
              ...(teamsUntil ? { until: Number(teamsUntil) } : {}),
            }
          default:
            return base
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    apiKey: { type: 'string', description: 'Vercel access token' },
    projectId: { type: 'string', description: 'Project ID or name' },
    deploymentsProjectId: {
      type: 'string',
      description: 'Filter deployments by project ID or name',
    },
    deploymentId: { type: 'string', description: 'Deployment ID or hostname' },
    name: { type: 'string', description: 'Project name' },
    projectName: { type: 'string', description: 'New project name' },
    updateProjectName: { type: 'string', description: 'Renamed project name for update_project' },
    project: { type: 'string', description: 'Project ID override' },
    redeployId: { type: 'string', description: 'Deployment ID to redeploy' },
    target: { type: 'string', description: 'Target environment filter' },
    deployTarget: { type: 'string', description: 'Deployment target environment' },
    deploymentGitSource: { type: 'string', description: 'JSON git source for the deployment' },
    deploymentForceNew: { type: 'string', description: 'Whether to force a new deployment' },
    withGitRepoInfo: { type: 'string', description: 'Whether to include git repo info' },
    eventsDirection: { type: 'string', description: 'Order of deployment events' },
    eventsLimit: { type: 'string', description: 'Maximum number of deployment events to return' },
    eventsSince: { type: 'string', description: 'Only events after this timestamp' },
    eventsUntil: { type: 'string', description: 'Only events before this timestamp' },
    state: { type: 'string', description: 'Deployment state filter' },
    search: { type: 'string', description: 'Project search query' },
    projectsFrom: { type: 'string', description: 'Pagination continuation token' },
    deploymentsApp: { type: 'string', description: 'Filter deployments by deployment name' },
    deploymentsSince: { type: 'string', description: 'Only deployments after this timestamp' },
    deploymentsUntil: { type: 'string', description: 'Only deployments before this timestamp' },
    deploymentsLimit: { type: 'string', description: 'Maximum number of deployments to return' },
    deploymentsBranch: { type: 'string', description: 'Filter deployments by Git branch' },
    deploymentsSha: { type: 'string', description: 'Filter deployments by Git commit SHA' },
    deploymentsRollbackCandidate: {
      type: 'string',
      description: 'Filter deployments by instant-rollback candidacy',
    },
    rollbackDescription: { type: 'string', description: 'Reason for the rollback' },
    deploymentCustomEnvironment: {
      type: 'string',
      description: 'Custom environment slug or ID to deploy to',
    },
    deploymentWithLatestCommit: {
      type: 'boolean',
      description: 'Redeploy the latest commit of the branch instead of the original commit',
    },
    deploymentMeta: { type: 'json', description: 'Metadata key-value pairs for the deployment' },
    deploymentProjectSettings: {
      type: 'json',
      description: 'Project settings to apply to the deployment',
    },
    projectsRepo: { type: 'string', description: 'Filter projects by connected repository' },
    commandForIgnoringBuildStep: {
      type: 'string',
      description: 'Command that decides whether to skip a build',
    },
    serverlessFunctionRegion: { type: 'string', description: 'Region for Vercel Functions' },
    gitRepository: { type: 'json', description: 'Git repository to connect to a new project' },
    environmentVariables: {
      type: 'json',
      description: 'Environment variables to create with a new project',
    },
    projectDomainsTarget: { type: 'string', description: 'Filter project domains by target' },
    projectDomainsVerified: {
      type: 'string',
      description: 'Filter project domains by verification status',
    },
    projectDomainCustomEnvironmentId: {
      type: 'string',
      description: 'Custom environment to link a project domain to',
    },
    removeRedirects: {
      type: 'boolean',
      description: 'Also remove project domains that redirect to the removed domain',
    },
    domainConfigProjectId: {
      type: 'string',
      description: 'Project the domain will be added to, for domain config recommendations',
    },
    pageUntil: { type: 'string', description: 'Timestamp to page back from (nextTimestamp)' },
    envUpsert: { type: 'boolean', description: 'Update the variable if it already exists' },
    edgeConfigItemKey: { type: 'string', description: 'Edge Config item key' },
    memberEmail: { type: 'string', description: 'Email address to invite to the team' },
    memberUid: { type: 'string', description: 'User ID of the team member' },
    teamMemberRole: { type: 'string', description: 'Team role to assign' },
    memberProjects: {
      type: 'json',
      description: 'Project roles for the invited or updated member',
    },
    memberConfirmed: { type: 'boolean', description: 'Approve a pending access request' },
    activityTypes: { type: 'string', description: 'Comma-separated activity event types' },
    activityProjectIds: { type: 'string', description: 'Comma-separated project IDs' },
    activityPrincipalId: { type: 'string', description: 'Only events by this user' },
    activityLimit: { type: 'string', description: 'Maximum number of activity events' },
    activitySince: { type: 'string', description: 'Only activity events after this timestamp' },
    framework: { type: 'string', description: 'Project framework' },
    buildCommand: { type: 'string', description: 'Build command' },
    outputDirectory: { type: 'string', description: 'Output directory' },
    installCommand: { type: 'string', description: 'Install command' },
    rootDirectory: { type: 'string', description: 'Root directory of the project' },
    nodeVersion: { type: 'string', description: 'Node.js version' },
    devCommand: { type: 'string', description: 'Dev command' },
    domainName: { type: 'string', description: 'Domain name' },
    dnsRecordsLimit: { type: 'string', description: 'Maximum number of DNS records to return' },
    projectDomainsLimit: {
      type: 'string',
      description: 'Maximum number of project domains to return',
    },
    envId: { type: 'string', description: 'Environment variable ID' },
    envKey: { type: 'string', description: 'Environment variable key' },
    envValue: { type: 'string', description: 'Environment variable value' },
    envTarget: { type: 'string', description: 'Target environments' },
    envType: { type: 'string', description: 'Variable type' },
    envGitBranch: { type: 'string', description: 'Git branch for the environment variable' },
    envComment: { type: 'string', description: 'Comment for the environment variable' },
    envVarsDecrypt: { type: 'string', description: 'Whether to return decrypted values' },
    envVarsGitBranch: { type: 'string', description: 'Filter environment variables by git branch' },
    recordName: { type: 'string', description: 'DNS record name' },
    recordType: { type: 'string', description: 'DNS record type' },
    recordValue: { type: 'string', description: 'DNS record value' },
    recordId: { type: 'string', description: 'DNS record ID' },
    recordMxPriority: { type: 'string', description: 'Priority for MX records' },
    srvTarget: { type: 'string', description: 'Target hostname for SRV records' },
    srvWeight: { type: 'string', description: 'Weight for SRV records' },
    srvPort: { type: 'string', description: 'Port for SRV records' },
    srvPriority: { type: 'string', description: 'Priority for SRV records' },
    httpsTarget: { type: 'string', description: 'Target hostname for HTTPS records' },
    httpsPriority: { type: 'string', description: 'Priority for HTTPS records' },
    httpsParams: { type: 'string', description: 'Optional service parameters for HTTPS records' },
    recordComment: { type: 'string', description: 'Comment for the new DNS record' },
    updateRecordName: { type: 'string', description: 'Updated DNS record name' },
    updateRecordType: { type: 'string', description: 'Updated DNS record type' },
    updateRecordValue: { type: 'string', description: 'Updated DNS record value' },
    updateRecordTtl: { type: 'string', description: 'Updated DNS record TTL' },
    updateRecordMxPriority: { type: 'string', description: 'Updated MX record priority' },
    updateSrvTarget: { type: 'string', description: 'Updated target hostname for SRV records' },
    updateSrvWeight: { type: 'string', description: 'Updated weight for SRV records' },
    updateSrvPort: { type: 'string', description: 'Updated port for SRV records' },
    updateSrvPriority: { type: 'string', description: 'Updated priority for SRV records' },
    updateHttpsTarget: { type: 'string', description: 'Updated target hostname for HTTPS records' },
    updateHttpsPriority: { type: 'string', description: 'Updated priority for HTTPS records' },
    updateHttpsParams: {
      type: 'string',
      description: 'Updated service parameters for HTTPS records',
    },
    updateRecordComment: { type: 'string', description: 'Updated DNS record comment' },
    updateDomainRedirect: { type: 'string', description: 'Project domain redirect target' },
    updateDomainRedirectStatusCode: {
      type: 'string',
      description: 'Project domain redirect status code',
    },
    updateDomainGitBranch: { type: 'string', description: 'Project domain git branch' },
    aliasId: { type: 'string', description: 'Alias ID' },
    aliasDeploymentId: { type: 'string', description: 'Deployment ID for alias' },
    aliasName: { type: 'string', description: 'Alias domain' },
    aliasRedirect: { type: 'string', description: 'Hostname to 307-redirect the alias to' },
    edgeConfigId: { type: 'string', description: 'Edge Config ID' },
    edgeConfigSlug: { type: 'string', description: 'Edge Config slug' },
    edgeConfigItems: { type: 'string', description: 'Edge Config items JSON' },
    teamId: { type: 'string', description: 'Team ID for scoping' },
    teamSlug: { type: 'string', description: 'Team slug for scoping (alternative to Team ID)' },
    teamIdParam: { type: 'string', description: 'Team ID parameter' },
    memberRole: { type: 'string', description: 'Team member role filter' },
    teamMembersLimit: { type: 'string', description: 'Maximum number of team members to return' },
    teamMembersSince: { type: 'string', description: 'Only members added since this timestamp' },
    teamMembersUntil: { type: 'string', description: 'Only members added until this timestamp' },
    teamMembersSearch: {
      type: 'string',
      description: 'Search team members by name, username, or email',
    },
    teamsLimit: { type: 'string', description: 'Maximum number of teams to return' },
    teamsSince: { type: 'string', description: 'Only teams created since this timestamp' },
    teamsUntil: { type: 'string', description: 'Only teams created until this timestamp' },
    webhookId: { type: 'string', description: 'Webhook ID' },
    webhookUrl: { type: 'string', description: 'Webhook URL' },
    webhookEvents: { type: 'string', description: 'Comma-separated event names' },
    webhookProjectIds: { type: 'string', description: 'Comma-separated project IDs' },
    checkDeploymentId: { type: 'string', description: 'Deployment ID for checks' },
    checkId: { type: 'string', description: 'Check ID' },
    checkName: { type: 'string', description: 'Check name' },
    checkBlocking: { type: 'string', description: 'Whether check blocks deployment' },
    checkPath: { type: 'string', description: 'Page path being checked' },
    checkDetailsUrl: { type: 'string', description: 'URL for check details' },
    checkStatus: { type: 'string', description: 'Check status' },
    checkConclusion: { type: 'string', description: 'Check conclusion' },
    checkExternalId: { type: 'string', description: 'External identifier for the check' },
    checkRerequestable: { type: 'string', description: 'Whether the check can be rerequested' },
    checkOutput: { type: 'string', description: 'JSON check output metrics' },
    checkAutoUpdate: {
      type: 'string',
      description: 'Whether to mark the check as running immediately on rerequest',
    },
  },
  outputs: {
    deployments: {
      type: 'array',
      description: 'List of deployments',
      condition: { field: 'operation', value: 'list_deployments' },
    },
    projects: {
      type: 'array',
      description: 'List of projects',
      condition: { field: 'operation', value: 'list_projects' },
    },
    domains: {
      type: 'array',
      description: 'List of domains',
      condition: {
        field: 'operation',
        value: ['list_domains', 'list_project_domains'],
      },
    },
    envs: {
      type: 'array',
      description: 'List of environment variables',
      condition: { field: 'operation', value: 'get_env_vars' },
    },
    records: {
      type: 'array',
      description: 'List of DNS records',
      condition: { field: 'operation', value: 'list_dns_records' },
    },
    aliases: {
      type: 'array',
      description: 'List of aliases',
      condition: { field: 'operation', value: ['list_aliases', 'list_deployment_aliases'] },
    },
    edgeConfigs: {
      type: 'array',
      description: 'List of edge configs',
      condition: { field: 'operation', value: 'list_edge_configs' },
    },
    items: {
      type: 'array',
      description: 'Edge config items',
      condition: { field: 'operation', value: 'get_edge_config_items' },
    },
    teams: {
      type: 'array',
      description: 'List of teams',
      condition: { field: 'operation', value: 'list_teams' },
    },
    members: {
      type: 'array',
      description: 'List of team members',
      condition: { field: 'operation', value: 'list_team_members' },
    },
    events: {
      type: 'array',
      description:
        'Deployment build log events, activity events, or the events a webhook subscribes to',
      condition: {
        field: 'operation',
        value: ['get_deployment_events', 'list_events', 'create_webhook', 'get_webhook'],
      },
    },
    files: {
      type: 'array',
      description: 'Deployment file tree',
      condition: { field: 'operation', value: 'list_deployment_files' },
    },
    webhooks: {
      type: 'array',
      description: 'List of webhooks',
      condition: { field: 'operation', value: 'list_webhooks' },
    },
    checks: {
      type: 'array',
      description: 'List of deployment checks',
      condition: { field: 'operation', value: 'list_checks' },
    },
    id: {
      type: 'string',
      description: 'Resource ID',
    },
    name: {
      type: 'string',
      description: 'Resource name',
    },
    url: {
      type: 'string',
      description: 'Deployment or webhook URL',
      condition: {
        field: 'operation',
        value: [
          'get_deployment',
          'create_deployment',
          'cancel_deployment',
          'create_webhook',
          'get_webhook',
        ],
      },
    },
    state: {
      type: 'string',
      description: 'Deployment state',
      condition: {
        field: 'operation',
        value: ['cancel_deployment', 'delete_deployment'],
      },
    },
    readyState: {
      type: 'string',
      description: 'Deployment ready state (QUEUED, BUILDING, READY, ERROR, CANCELED, ...)',
      condition: { field: 'operation', value: ['get_deployment', 'create_deployment'] },
    },
    rolledBack: {
      type: 'boolean',
      description: 'Whether Vercel accepted the rollback',
      condition: { field: 'operation', value: 'rollback_deployment' },
    },
    deploymentId: {
      type: 'string',
      description:
        'Deployment ID: the one production traffic now points to (rollback), or the deployment an alias or check belongs to',
      condition: {
        field: 'operation',
        value: ['rollback_deployment', 'get_alias', 'get_check', 'create_check', 'update_check'],
      },
    },
    key: {
      type: 'string',
      description: 'Environment variable or Edge Config item key',
      condition: {
        field: 'operation',
        value: ['get_env_var', 'create_env_var', 'update_env_var', 'get_edge_config_item'],
      },
    },
    value: {
      type: 'json',
      description: 'Environment variable, DNS record or Edge Config item value',
      condition: {
        field: 'operation',
        value: [
          'get_env_var',
          'create_env_var',
          'update_env_var',
          'update_dns_record',
          'get_edge_config_item',
        ],
      },
    },
    exists: {
      type: 'boolean',
      description: 'Whether the Edge Config item key exists',
      condition: { field: 'operation', value: 'get_edge_config_item' },
    },
    uid: {
      type: 'string',
      description: 'Deployment, domain, alias, DNS record or invited user ID',
      condition: {
        field: 'operation',
        value: [
          'delete_deployment',
          'delete_domain',
          'invite_team_member',
          'get_alias',
          'create_alias',
          'create_dns_record',
        ],
      },
    },
    status: {
      type: 'string',
      description: 'Deployment, check, alias deletion or Edge Config update status',
      condition: {
        field: 'operation',
        value: [
          'get_deployment',
          'cancel_deployment',
          'get_check',
          'create_check',
          'update_check',
          'delete_alias',
          'update_edge_config_items',
        ],
      },
    },
    removed: {
      type: 'boolean',
      description: 'Whether the team member was removed',
      condition: { field: 'operation', value: 'remove_team_member' },
    },
    deleted: {
      type: 'boolean',
      description: 'Whether the resource was deleted',
      condition: {
        field: 'operation',
        value: [
          'delete_project',
          'remove_project_domain',
          'delete_domain',
          'delete_dns_record',
          'delete_env_var',
          'delete_webhook',
          'delete_edge_config',
        ],
      },
    },
    verified: {
      type: 'boolean',
      description: 'Whether the domain is verified',
      condition: {
        field: 'operation',
        value: [
          'add_domain',
          'get_domain',
          'add_project_domain',
          'get_project_domain',
          'update_project_domain',
          'verify_project_domain',
        ],
      },
    },
    promoted: {
      type: 'boolean',
      description: 'Whether the deployment was promoted to production',
      condition: { field: 'operation', value: 'promote_deployment' },
    },
    count: {
      type: 'number',
      description: 'Number of items returned',
    },
    hasMore: {
      type: 'boolean',
      description: 'Whether more results are available',
    },
    nextFrom: {
      type: 'string',
      description: 'Continuation token to pass as From to fetch the next page of projects',
      condition: { field: 'operation', value: 'list_projects' },
    },
    nextTimestamp: {
      type: 'number',
      description: 'Timestamp to pass as Until to fetch the next page',
      condition: {
        field: 'operation',
        value: [
          'list_deployments',
          'list_domains',
          'list_dns_records',
          'list_aliases',
          'list_project_domains',
        ],
      },
    },
  },
}

export const VercelBlockMeta = {
  tags: ['cloud', 'ci-cd'],
  url: 'https://vercel.com',
  templates: [
    {
      icon: VercelIcon,
      title: 'Vercel deployment monitor',
      prompt:
        'Build a scheduled workflow that polls Vercel for the latest deployments across my projects every five minutes, detects failed or stuck builds, fetches the build logs, summarizes the failure cause, and posts an actionable alert to Slack with a deep link to the deployment.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'monitoring', 'engineering'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: VercelIcon,
      title: 'Vercel preview deploy reviewer',
      prompt:
        'Build a workflow that watches GitHub pull requests, finds the matching Vercel preview deployment, captures the preview URL, runs a smoke check against critical pages, and posts a status comment on the pull request with the preview link and any issues found.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'engineering', 'automation'],
      alsoIntegrations: ['github'],
    },
    {
      icon: VercelIcon,
      title: 'Vercel env variable auditor',
      prompt:
        'Create a scheduled weekly workflow that pulls environment variables from every Vercel project, compares them to a reference list in a table, flags drift, missing keys, and stale values, and emails a remediation report to the platform team.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'enterprise', 'monitoring'],
    },
    {
      icon: VercelIcon,
      title: 'Vercel domain and DNS inventory',
      prompt:
        'Build a scheduled workflow that lists every domain and DNS record across my Vercel account weekly, logs them into a tracking table, and sends a Slack diff of any added, removed, or modified records so DNS changes never go unnoticed.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'monitoring', 'infrastructure'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: VercelIcon,
      title: 'Vercel project pause guard',
      prompt:
        'Build a scheduled workflow that scans Vercel projects daily for low-traffic or stale candidates flagged in a table, pauses projects that meet the criteria, and Slacks a digest of paused and unpaused projects to the platform team for review.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'enterprise', 'automation'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: VercelIcon,
      title: 'Vercel deploy log triage',
      prompt:
        'Create a workflow that fires after each Vercel deployment, fetches the build and runtime logs, classifies warnings and errors with an agent, groups recurring issues, and opens a Linear ticket per cluster so platform regressions get addressed early.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'monitoring', 'engineering'],
      alsoIntegrations: ['linear'],
    },
    {
      icon: VercelIcon,
      title: 'Vercel failed deploy recovery',
      prompt:
        'Build a workflow that watches Vercel for failed production deployments, identifies the last known good production deployment, rolls production back to it instantly without a rebuild, and posts a Slack incident summary with the failure cause and rollback confirmation.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'monitoring', 'automation'],
      alsoIntegrations: ['slack'],
    },
  ],
  skills: [
    {
      name: 'monitor-deployments',
      description: 'List recent Vercel deployments, surface failed builds, and pull their logs.',
      content:
        '# Monitor Vercel Deployments\n\nKeep an eye on builds so failures are caught fast.\n\n## Steps\n1. Use the List Deployments operation with your access token, optionally filtering by Project ID, Target (production), and State (ERROR).\n2. For any failed or stuck deployment, use Get Deployment Logs with the Deployment ID to pull the build events.\n3. Summarize the failure cause from the log events.\n4. Use Get Deployment for full detail including the deployment URL and state.\n\n## Output\nReturn the list of deployments with their state, plus a short summary of any failed build and a link to investigate.',
    },
    {
      name: 'rollback-deployment',
      description:
        'Instantly roll production back to the last known good Vercel deployment after a bad release.',
      content:
        '# Roll Back a Vercel Deployment\n\nRecover production by pointing traffic back to a previous production deployment, with no rebuild.\n\n## Steps\n1. Use List Deployments filtered to the project, Target production, and State READY to find the last good deployment (its isRollbackCandidate is true).\n2. Use Roll Back Deployment with the Project ID, that deployment ID, and a short Reason.\n3. Optionally use Cancel Deployment on a broken build that is still running.\n4. Once a fix ships, use Promote Deployment on the new production deployment to move traffic forward again.\n\n## Output\nReturn the deployment production now serves and the rollback reason so the incident can be announced.',
    },
    {
      name: 'manage-env-vars',
      description: 'Read, create, or update environment variables on a Vercel project.',
      content:
        '# Manage Vercel Environment Variables\n\nKeep a project configuration correct across environments.\n\n## Steps\n1. Use Get Environment Variables with the Project ID to read the current variables.\n2. To add one, use Create Environment Variable with the Key, Value, Target Environments (for example production,preview), and Variable Type.\n3. To change one, use Update Environment Variable with the Env Variable ID and the new value.\n4. Use Delete Environment Variable with the Env Variable ID to remove a stale key.\n\n## Output\nReturn the resulting variable list or confirmation of the create, update, or delete so configuration changes are auditable.',
    },
    {
      name: 'audit-domains-and-dns',
      description: 'Inventory Vercel domains and DNS records and manage records for a domain.',
      content:
        '# Audit Vercel Domains and DNS\n\nTrack domains and DNS so changes never go unnoticed.\n\n## Steps\n1. Use List Domains for the account inventory, and List DNS Records with a Domain to see its records.\n2. To add a record, use Create DNS Record with the Domain, Record Name, Record Type (A, CNAME, TXT, etc.), and Value.\n3. To remove one, use Delete DNS Record with the Domain and Record ID.\n4. Use Get Domain Config to verify a domain is correctly configured.\n\n## Output\nReturn the domain and DNS record inventory, or confirmation of any record change, for the tracking log.',
    },
    {
      name: 'manage-team-access',
      description: 'Invite, re-role, or remove members of a Vercel team.',
      content:
        '# Manage Vercel Team Access\n\nKeep team membership in line with who should have access. The access token must belong to a team owner.\n\n## Steps\n1. Use List Team Members with the Team ID to see current members, roles, and pending access requests.\n2. To add someone, use Invite Team Member with the Team ID, Email, and Role (for example DEVELOPER or VIEWER).\n3. To change a role or approve a pending request, use Update Team Member with the Member User ID and the new Role, or turn on Approve Access Request.\n4. To offboard someone, use Remove Team Member with the Member User ID.\n\n## Output\nReturn each membership change with the user, old role, and new role so it can be logged.',
    },
    {
      name: 'read-edge-config-flags',
      description: 'Read and flip feature flags stored in a Vercel Edge Config.',
      content:
        '# Read and Update Edge Config Flags\n\nEdge Config stores low-latency settings such as feature flags that deployed apps read at the edge.\n\n## Steps\n1. Use List Edge Configs to find the store, then Get Edge Config Item with its ID and the flag key to read the current value.\n2. To change flags, use Update Edge Config Items with items like [{"operation":"upsert","key":"new-checkout","value":true}].\n3. Read the item again to confirm the new value.\n\n## Output\nReturn each flag key with its previous and new value.',
    },
    {
      name: 'audit-account-activity',
      description: 'Review recent Vercel account or team activity for an audit trail.',
      content:
        '# Audit Vercel Activity\n\nSee who changed what across projects, domains, and members.\n\n## Steps\n1. Use List Activity Events, setting the Team ID scope for team activity, and optionally Event Types, Project IDs, or a User ID.\n2. Page back with Until set to the oldest createdAt returned.\n3. Group events by user and type and flag unexpected changes, such as deletions or role changes.\n\n## Output\nReturn a dated summary of notable events with who made each change.',
    },
  ],
} as const satisfies BlockMeta

export const VercelV2Block: BlockConfig = {
  ...VercelBlock,
  type: 'vercel_v2',
  authMode: AuthMode.OAuth,
  hideFromToolbar: false,
  sunset: undefined,
  ...withSavedCredential(VercelBlock, {
    id: 'credential',
    type: 'oauth-input',
    serviceId: 'vercel',
    title: 'Vercel Credential',
  }),
}
