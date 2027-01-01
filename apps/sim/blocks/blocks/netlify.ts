import { NetlifyIcon } from '@/components/icons'
import {
  AuthMode,
  type BlockConfig,
  type BlockMeta,
  type BlockToolParamsContext,
  IntegrationType,
} from '@/blocks/types'
import { blockFieldOrToolArg, mapperOperation } from '@/blocks/utils'

const SITE_ID_OPERATIONS = [
  'netlify_get_site',
  'netlify_update_site',
  'netlify_delete_site',
  'netlify_purge_cache',
  'netlify_list_deploys',
  'netlify_restore_deploy',
  'netlify_rollback_deploy',
  'netlify_list_builds',
  'netlify_start_build',
  'netlify_list_build_hooks',
  'netlify_create_build_hook',
  'netlify_delete_build_hook',
  'netlify_list_forms',
  'netlify_delete_form',
  'netlify_list_site_submissions',
]
const DEPLOY_ID_OPERATIONS = [
  'netlify_get_deploy',
  'netlify_cancel_deploy',
  'netlify_restore_deploy',
  'netlify_lock_deploy',
  'netlify_unlock_deploy',
  'netlify_delete_deploy',
]
const ENV_OPERATIONS = [
  'netlify_list_env_vars',
  'netlify_get_env_var',
  'netlify_create_env_var',
  'netlify_update_env_var',
  'netlify_set_env_var_value',
  'netlify_delete_env_var',
  'netlify_delete_env_var_value',
]
const ENV_KEY_OPERATIONS = ENV_OPERATIONS.filter((op) => op !== 'netlify_list_env_vars')
const ENV_WRITE_OPERATIONS = ['netlify_create_env_var', 'netlify_update_env_var']
const ENV_VALUE_OPERATIONS = [...ENV_WRITE_OPERATIONS, 'netlify_set_env_var_value']
const ACCOUNT_ID_OPERATIONS = ['netlify_get_account', 'netlify_get_build_status', ...ENV_OPERATIONS]
const ACCOUNT_SLUG_OPERATIONS = ['netlify_create_site', 'netlify_create_dns_zone']
const TEAM_FILTER_OPERATIONS = ['netlify_list_sites', 'netlify_list_dns_zones']
const SITE_SETTINGS_OPERATIONS = ['netlify_create_site', 'netlify_update_site']
const PAGED_OPERATIONS = [
  'netlify_list_sites',
  'netlify_list_deploys',
  'netlify_list_builds',
  'netlify_list_form_submissions',
  'netlify_list_site_submissions',
]
const ZONE_ID_OPERATIONS = [
  'netlify_get_dns_zone',
  'netlify_delete_dns_zone',
  'netlify_list_dns_records',
  'netlify_get_dns_record',
  'netlify_create_dns_record',
  'netlify_delete_dns_record',
]
const DNS_RECORD_ID_OPERATIONS = ['netlify_get_dns_record', 'netlify_delete_dns_record']
const DEPLOY_KEY_ID_OPERATIONS = ['netlify_get_deploy_key', 'netlify_delete_deploy_key']
const FORM_ID_OPERATIONS = ['netlify_delete_form', 'netlify_list_form_submissions']
const SUBMISSION_LIST_OPERATIONS = [
  'netlify_list_form_submissions',
  'netlify_list_site_submissions',
]
const SRV_RECORD_FIELDS = { field: 'type', value: 'SRV' }

/** A switch that narrows or opts in: on sends true, off sends nothing. */
function onlyWhenOn(value: unknown): true | undefined {
  return value === true || value === 'true' ? true : undefined
}

/** Maps block-only fields onto the tool param names they fill for the chosen operation. */
function operationFields(
  operation: string,
  params: Record<string, unknown>,
  context: BlockToolParamsContext | undefined
): Record<string, unknown> {
  const pick = (blockField: string, toolParam: string) =>
    blockFieldOrToolArg(context, params[blockField], params[toolParam])
  switch (operation) {
    case 'netlify_list_sites':
      return {
        name: pick('siteNameFilter', 'name'),
        accountSlug: pick('teamSlugFilter', 'accountSlug'),
      }
    case 'netlify_list_dns_zones':
      return { accountSlug: pick('teamSlugFilter', 'accountSlug') }
    case 'netlify_list_deploys':
      return { branch: pick('deployBranch', 'branch') }
    case 'netlify_start_build':
      return {
        title: pick('buildTitle', 'title'),
        clearCache: onlyWhenOn(params.clearCache),
        draft: onlyWhenOn(params.draft),
      }
    case 'netlify_create_site':
      return { configureDns: onlyWhenOn(params.configureDns) }
    case 'netlify_create_dns_zone':
      return { name: pick('zoneName', 'name'), siteId: pick('zoneSiteId', 'siteId') }
    case 'netlify_create_dns_record':
      return { value: pick('recordValue', 'value') }
    default:
      if (ENV_OPERATIONS.includes(operation)) {
        return {
          siteId: pick('envSiteId', 'siteId'),
          isSecret: onlyWhenOn(params.isSecret),
        }
      }
      return {}
  }
}

export const NetlifyBlock: BlockConfig = {
  type: 'netlify',
  name: 'Netlify',
  description: 'Manage Netlify sites, deploys, builds, environment variables, forms, and DNS',
  authMode: AuthMode.OAuth,
  longDescription:
    'Manage Netlify sites and their deploys: list, create, update and delete sites, start builds, cancel, lock, restore and roll back deploys, manage build hooks and environment variables, read and delete form submissions, manage DNS zones and records and deploy keys, purge the CDN cache, and read the current user and teams.',
  docsLink: 'https://docs.sim.ai/integrations/netlify',
  category: 'tools',
  integrationType: IntegrationType.DevOps,
  bgColor: '#131619',
  icon: NetlifyIcon,
  canvasPresentation: {
    defaultTitle: 'Netlify',
    sentences: {
      byOperation: {
        netlify_list_sites: ['List sites', { text: 'in team', field: 'teamSlugFilter' }],
        netlify_get_site: [{ text: 'Read site', field: 'siteId', core: true }],
        netlify_create_site: ['Create a site', { text: 'named', field: 'name' }],
        netlify_update_site: [{ text: 'Update site', field: 'siteId', core: true }],
        netlify_delete_site: [{ text: 'Delete site', field: 'siteId', core: true }],
        netlify_purge_cache: [{ text: 'Purge the cache of site', field: 'siteId', core: true }],
        netlify_list_deploys: [{ text: 'List the deploys of site', field: 'siteId', core: true }],
        netlify_get_deploy: [{ text: 'Read deploy', field: 'deployId', core: true }],
        netlify_cancel_deploy: [{ text: 'Cancel deploy', field: 'deployId', core: true }],
        netlify_restore_deploy: [
          { text: 'Publish deploy', field: 'deployId', core: true },
          { text: 'of site', field: 'siteId', core: true },
        ],
        netlify_rollback_deploy: [
          { text: 'Roll back the production deploy of site', field: 'siteId', core: true },
        ],
        netlify_lock_deploy: [{ text: 'Lock deploy', field: 'deployId', core: true }],
        netlify_unlock_deploy: [{ text: 'Unlock deploy', field: 'deployId', core: true }],
        netlify_delete_deploy: [{ text: 'Delete deploy', field: 'deployId', core: true }],
        netlify_list_builds: [{ text: 'List the builds of site', field: 'siteId', core: true }],
        netlify_get_build: [{ text: 'Read build', field: 'buildId', core: true }],
        netlify_start_build: [
          { text: 'Start a build of site', field: 'siteId', core: true },
          { text: 'from branch', field: 'branch' },
        ],
        netlify_get_build_status: [
          { text: 'Read the build status of team', field: 'accountId', core: true },
        ],
        netlify_list_build_hooks: [
          { text: 'List the build hooks of site', field: 'siteId', core: true },
        ],
        netlify_create_build_hook: [
          { text: 'Create build hook', field: 'title', core: true },
          { text: 'on site', field: 'siteId', core: true },
        ],
        netlify_delete_build_hook: [
          { text: 'Delete build hook', field: 'buildHookId', core: true },
        ],
        netlify_list_env_vars: [
          { text: 'List the environment variables of team', field: 'accountId', core: true },
        ],
        netlify_get_env_var: [{ text: 'Read environment variable', field: 'key', core: true }],
        netlify_create_env_var: [{ text: 'Create environment variable', field: 'key', core: true }],
        netlify_update_env_var: [
          { text: 'Replace environment variable', field: 'key', core: true },
        ],
        netlify_set_env_var_value: [
          { text: 'Set', field: 'key', core: true },
          { text: 'for context', field: 'context' },
        ],
        netlify_delete_env_var: [{ text: 'Delete environment variable', field: 'key', core: true }],
        netlify_delete_env_var_value: [
          { text: 'Delete value', field: 'valueId', core: true },
          { text: 'of', field: 'key', core: true },
        ],
        netlify_list_forms: [{ text: 'List the forms of site', field: 'siteId', core: true }],
        netlify_delete_form: [{ text: 'Delete form', field: 'formId', core: true }],
        netlify_list_form_submissions: [
          { text: 'List the submissions of form', field: 'formId', core: true },
        ],
        netlify_list_site_submissions: [
          { text: 'List the form submissions of site', field: 'siteId', core: true },
        ],
        netlify_delete_submission: [
          { text: 'Delete submission', field: 'submissionId', core: true },
        ],
        netlify_list_dns_zones: ['List DNS zones', { text: 'in team', field: 'teamSlugFilter' }],
        netlify_get_dns_zone: [{ text: 'Read DNS zone', field: 'zoneId', core: true }],
        netlify_create_dns_zone: [{ text: 'Create a DNS zone for', field: 'zoneName', core: true }],
        netlify_delete_dns_zone: [{ text: 'Delete DNS zone', field: 'zoneId', core: true }],
        netlify_list_dns_records: [
          { text: 'List the records of DNS zone', field: 'zoneId', core: true },
        ],
        netlify_get_dns_record: [{ text: 'Read DNS record', field: 'dnsRecordId', core: true }],
        netlify_create_dns_record: [
          { text: 'Add', field: 'type', core: true },
          { text: 'record for', field: 'hostname', core: true },
        ],
        netlify_delete_dns_record: [
          { text: 'Delete DNS record', field: 'dnsRecordId', core: true },
        ],
        netlify_list_deploy_keys: ['List deploy keys'],
        netlify_get_deploy_key: [{ text: 'Read deploy key', field: 'deployKeyId', core: true }],
        netlify_create_deploy_key: ['Create a deploy key'],
        netlify_delete_deploy_key: [
          { text: 'Delete deploy key', field: 'deployKeyId', core: true },
        ],
        netlify_get_current_user: ['Read the current user'],
        netlify_list_accounts: ['List teams'],
        netlify_get_account: [{ text: 'Read team', field: 'accountId', core: true }],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'List Sites', id: 'netlify_list_sites' },
        { label: 'Get Site', id: 'netlify_get_site' },
        { label: 'Create Site', id: 'netlify_create_site' },
        { label: 'Update Site', id: 'netlify_update_site' },
        { label: 'Delete Site', id: 'netlify_delete_site' },
        { label: 'Purge Cache', id: 'netlify_purge_cache' },
        { label: 'List Deploys', id: 'netlify_list_deploys' },
        { label: 'Get Deploy', id: 'netlify_get_deploy' },
        { label: 'Cancel Deploy', id: 'netlify_cancel_deploy' },
        { label: 'Restore Deploy', id: 'netlify_restore_deploy' },
        { label: 'Roll Back Deploy', id: 'netlify_rollback_deploy' },
        { label: 'Lock Deploy', id: 'netlify_lock_deploy' },
        { label: 'Unlock Deploy', id: 'netlify_unlock_deploy' },
        { label: 'Delete Deploy', id: 'netlify_delete_deploy' },
        { label: 'List Builds', id: 'netlify_list_builds' },
        { label: 'Get Build', id: 'netlify_get_build' },
        { label: 'Start Build', id: 'netlify_start_build' },
        { label: 'Get Team Build Status', id: 'netlify_get_build_status' },
        { label: 'List Build Hooks', id: 'netlify_list_build_hooks' },
        { label: 'Create Build Hook', id: 'netlify_create_build_hook' },
        { label: 'Delete Build Hook', id: 'netlify_delete_build_hook' },
        { label: 'List Environment Variables', id: 'netlify_list_env_vars' },
        { label: 'Get Environment Variable', id: 'netlify_get_env_var' },
        { label: 'Create Environment Variable', id: 'netlify_create_env_var' },
        { label: 'Update Environment Variable', id: 'netlify_update_env_var' },
        { label: 'Set Environment Variable Value', id: 'netlify_set_env_var_value' },
        { label: 'Delete Environment Variable', id: 'netlify_delete_env_var' },
        { label: 'Delete Environment Variable Value', id: 'netlify_delete_env_var_value' },
        { label: 'List Forms', id: 'netlify_list_forms' },
        { label: 'Delete Form', id: 'netlify_delete_form' },
        { label: 'List Form Submissions', id: 'netlify_list_form_submissions' },
        { label: 'List Site Submissions', id: 'netlify_list_site_submissions' },
        { label: 'Delete Submission', id: 'netlify_delete_submission' },
        { label: 'List DNS Zones', id: 'netlify_list_dns_zones' },
        { label: 'Get DNS Zone', id: 'netlify_get_dns_zone' },
        { label: 'Create DNS Zone', id: 'netlify_create_dns_zone' },
        { label: 'Delete DNS Zone', id: 'netlify_delete_dns_zone' },
        { label: 'List DNS Records', id: 'netlify_list_dns_records' },
        { label: 'Get DNS Record', id: 'netlify_get_dns_record' },
        { label: 'Create DNS Record', id: 'netlify_create_dns_record' },
        { label: 'Delete DNS Record', id: 'netlify_delete_dns_record' },
        { label: 'List Deploy Keys', id: 'netlify_list_deploy_keys' },
        { label: 'Get Deploy Key', id: 'netlify_get_deploy_key' },
        { label: 'Create Deploy Key', id: 'netlify_create_deploy_key' },
        { label: 'Delete Deploy Key', id: 'netlify_delete_deploy_key' },
        { label: 'Get Current User', id: 'netlify_get_current_user' },
        { label: 'List Teams', id: 'netlify_list_accounts' },
        { label: 'Get Team', id: 'netlify_get_account' },
      ],
      value: () => 'netlify_list_sites',
    },
    {
      id: 'credential',
      title: 'Netlify Account',
      type: 'oauth-input',
      serviceId: 'netlify',
      credentialKind: 'service-account',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      placeholder: 'Select Netlify credential',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Netlify Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'siteId',
      title: 'Site ID',
      type: 'short-input',
      placeholder: 'Site ID, or a domain such as mysite.netlify.app',
      condition: { field: 'operation', value: SITE_ID_OPERATIONS },
      required: { field: 'operation', value: SITE_ID_OPERATIONS },
    },
    {
      id: 'deployId',
      title: 'Deploy ID',
      type: 'short-input',
      placeholder: 'Enter deploy ID',
      condition: { field: 'operation', value: DEPLOY_ID_OPERATIONS },
      required: { field: 'operation', value: DEPLOY_ID_OPERATIONS },
    },
    {
      id: 'buildId',
      title: 'Build ID',
      type: 'short-input',
      placeholder: 'Enter build ID',
      condition: { field: 'operation', value: 'netlify_get_build' },
      required: { field: 'operation', value: 'netlify_get_build' },
    },
    {
      id: 'accountId',
      title: 'Team ID',
      type: 'short-input',
      placeholder: 'Team (account) ID from List Teams',
      condition: { field: 'operation', value: ACCOUNT_ID_OPERATIONS },
      required: { field: 'operation', value: ACCOUNT_ID_OPERATIONS },
    },
    {
      id: 'name',
      title: 'Site Name',
      type: 'short-input',
      placeholder: 'my-site',
      condition: { field: 'operation', value: SITE_SETTINGS_OPERATIONS },
    },
    {
      id: 'customDomain',
      title: 'Custom Domain',
      type: 'short-input',
      placeholder: 'www.example.com',
      condition: { field: 'operation', value: SITE_SETTINGS_OPERATIONS },
    },
    {
      id: 'domainAliases',
      title: 'Domain Aliases',
      type: 'short-input',
      placeholder: 'example.com, blog.example.com',
      condition: { field: 'operation', value: SITE_SETTINGS_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'forceSsl',
      title: 'Force HTTPS',
      type: 'dropdown',
      options: [
        { label: 'Leave as is', id: '' },
        { label: 'On', id: 'true' },
        { label: 'Off', id: 'false' },
      ],
      condition: { field: 'operation', value: SITE_SETTINGS_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'password',
      title: 'Site Password',
      type: 'short-input',
      password: true,
      placeholder: 'Password visitors must enter',
      condition: { field: 'operation', value: SITE_SETTINGS_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'repo',
      title: 'Repository Settings',
      type: 'code',
      language: 'json',
      placeholder:
        '{"provider": "github", "repo_path": "owner/repo", "repo_branch": "main", "cmd": "npm run build", "dir": "dist"}',
      condition: { field: 'operation', value: SITE_SETTINGS_OPERATIONS },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a Netlify site repo settings JSON object with any of these keys: provider, repo_path, repo_branch, repo_url, cmd (build command), dir (publish directory), functions_dir, deploy_key_id, installation_id, allowed_branches (array), stop_builds (boolean). Return ONLY the JSON object.',
        placeholder: 'Describe the repository and build command',
        generationType: 'json-object',
      },
    },
    {
      id: 'configureDns',
      title: 'Configure Netlify DNS',
      type: 'switch',
      condition: { field: 'operation', value: 'netlify_create_site' },
      mode: 'advanced',
    },
    {
      id: 'accountSlug',
      title: 'Team Slug',
      type: 'short-input',
      placeholder: 'my-team',
      condition: { field: 'operation', value: ACCOUNT_SLUG_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'teamSlugFilter',
      title: 'Team Slug',
      type: 'short-input',
      placeholder: 'Only this team',
      condition: { field: 'operation', value: TEAM_FILTER_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'siteNameFilter',
      title: 'Name Contains',
      type: 'short-input',
      placeholder: 'Filter by site name',
      condition: { field: 'operation', value: 'netlify_list_sites' },
      mode: 'advanced',
    },
    {
      id: 'filter',
      title: 'Sites to List',
      type: 'dropdown',
      options: [
        { label: 'All', id: 'all' },
        { label: 'Owned', id: 'owner' },
        { label: 'Guest', id: 'guest' },
      ],
      condition: { field: 'operation', value: 'netlify_list_sites' },
      mode: 'advanced',
    },
    {
      id: 'cacheTags',
      title: 'Cache Tags',
      type: 'short-input',
      placeholder: 'Leave empty to purge the whole site',
      condition: { field: 'operation', value: 'netlify_purge_cache' },
    },
    {
      id: 'state',
      title: 'State',
      type: 'dropdown',
      options: [
        { label: 'All', id: '' },
        { label: 'New', id: 'new' },
        { label: 'Pending review', id: 'pending_review' },
        { label: 'Accepted', id: 'accepted' },
        { label: 'Rejected', id: 'rejected' },
        { label: 'Enqueued', id: 'enqueued' },
        { label: 'Building', id: 'building' },
        { label: 'Uploading', id: 'uploading' },
        { label: 'Uploaded', id: 'uploaded' },
        { label: 'Preparing', id: 'preparing' },
        { label: 'Prepared', id: 'prepared' },
        { label: 'Processing', id: 'processing' },
        { label: 'Processed', id: 'processed' },
        { label: 'Ready', id: 'ready' },
        { label: 'Error', id: 'error' },
        { label: 'Retrying', id: 'retrying' },
      ],
      condition: { field: 'operation', value: 'netlify_list_deploys' },
      mode: 'advanced',
    },
    {
      id: 'deployBranch',
      title: 'Branch',
      type: 'short-input',
      placeholder: 'main',
      condition: { field: 'operation', value: 'netlify_list_deploys' },
      mode: 'advanced',
    },
    {
      id: 'production',
      title: 'Production Only',
      type: 'switch',
      condition: { field: 'operation', value: 'netlify_list_deploys' },
      mode: 'advanced',
    },
    {
      id: 'deployPreviews',
      title: 'Deploy Previews Only',
      type: 'switch',
      condition: { field: 'operation', value: 'netlify_list_deploys' },
      mode: 'advanced',
    },
    {
      id: 'latestPublished',
      title: 'Latest Published Only',
      type: 'switch',
      condition: { field: 'operation', value: 'netlify_list_deploys' },
      mode: 'advanced',
    },
    {
      id: 'sha',
      title: 'Commit SHA',
      type: 'short-input',
      placeholder: 'Full 40-character commit SHA',
      condition: { field: 'operation', value: 'netlify_list_builds' },
      mode: 'advanced',
    },
    {
      id: 'branch',
      title: 'Branch',
      type: 'short-input',
      placeholder: 'Defaults to a production deploy',
      condition: {
        field: 'operation',
        value: ['netlify_start_build', 'netlify_create_build_hook'],
      },
    },
    {
      id: 'commitSha',
      title: 'Commit SHA',
      type: 'short-input',
      placeholder: 'Defaults to the head of the branch',
      condition: { field: 'operation', value: 'netlify_start_build' },
      mode: 'advanced',
    },
    {
      id: 'reviewId',
      title: 'Pull Request Number',
      type: 'short-input',
      placeholder: 'Builds a deploy preview, such as 42',
      condition: { field: 'operation', value: 'netlify_start_build' },
      mode: 'advanced',
    },
    {
      id: 'buildTitle',
      title: 'Build Title',
      type: 'short-input',
      placeholder: 'Content update from CMS',
      condition: { field: 'operation', value: 'netlify_start_build' },
      mode: 'advanced',
    },
    {
      id: 'clearCache',
      title: 'Clear Build Cache',
      type: 'switch',
      condition: { field: 'operation', value: 'netlify_start_build' },
      mode: 'advanced',
    },
    {
      id: 'draft',
      title: 'Draft Deploy',
      type: 'switch',
      condition: { field: 'operation', value: 'netlify_start_build' },
      mode: 'advanced',
    },
    {
      id: 'image',
      title: 'Build Image',
      type: 'short-input',
      placeholder: 'Build image tag',
      condition: { field: 'operation', value: 'netlify_start_build' },
      mode: 'advanced',
    },
    {
      id: 'templateId',
      title: 'Build Template ID',
      type: 'short-input',
      placeholder: 'Enter build template ID',
      condition: { field: 'operation', value: 'netlify_start_build' },
      mode: 'advanced',
    },
    {
      id: 'title',
      title: 'Build Hook Name',
      type: 'short-input',
      placeholder: 'CMS publish',
      condition: { field: 'operation', value: 'netlify_create_build_hook' },
      required: { field: 'operation', value: 'netlify_create_build_hook' },
    },
    {
      id: 'buildHookId',
      title: 'Build Hook ID',
      type: 'short-input',
      placeholder: 'Enter build hook ID',
      condition: { field: 'operation', value: 'netlify_delete_build_hook' },
      required: { field: 'operation', value: 'netlify_delete_build_hook' },
    },
    {
      id: 'key',
      title: 'Variable Name',
      type: 'short-input',
      placeholder: 'API_URL',
      condition: { field: 'operation', value: ENV_KEY_OPERATIONS },
      required: { field: 'operation', value: ENV_KEY_OPERATIONS },
    },
    {
      id: 'newKey',
      title: 'New Variable Name',
      type: 'short-input',
      placeholder: 'Leave empty to keep the current name',
      condition: { field: 'operation', value: 'netlify_update_env_var' },
      mode: 'advanced',
    },
    {
      id: 'value',
      title: 'Value',
      type: 'long-input',
      placeholder: 'Enter the value',
      condition: { field: 'operation', value: ENV_VALUE_OPERATIONS },
      required: { field: 'operation', value: 'netlify_set_env_var_value' },
    },
    {
      id: 'context',
      title: 'Deploy Context',
      type: 'dropdown',
      options: [
        { label: 'All', id: 'all' },
        { label: 'Production', id: 'production' },
        { label: 'Deploy previews', id: 'deploy-preview' },
        { label: 'Branch deploys', id: 'branch-deploy' },
        { label: 'One branch', id: 'branch' },
        { label: 'Local development', id: 'dev' },
        { label: 'Dev server', id: 'dev-server' },
      ],
      value: () => 'all',
      condition: { field: 'operation', value: ENV_VALUE_OPERATIONS },
    },
    {
      id: 'contextParameter',
      title: 'Branch Name',
      type: 'short-input',
      placeholder: 'staging',
      condition: {
        field: 'operation',
        value: ENV_VALUE_OPERATIONS,
        and: { field: 'context', value: 'branch' },
      },
      required: {
        field: 'operation',
        value: ENV_VALUE_OPERATIONS,
        and: { field: 'context', value: 'branch' },
      },
    },
    {
      id: 'values',
      title: 'Values by Context',
      type: 'code',
      language: 'json',
      placeholder:
        '[{"value": "https://api.example.com", "context": "production"}, {"value": "https://staging.example.com", "context": "deploy-preview"}]',
      condition: { field: 'operation', value: ENV_WRITE_OPERATIONS },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JSON array of Netlify environment variable values. Each item has value (string), context (one of all, dev, dev-server, branch-deploy, deploy-preview, production, branch) and, when context is branch, context_parameter (the branch name). Return ONLY the JSON array.',
        placeholder: 'Describe the value for each deploy context',
        generationType: 'json-array',
      },
    },
    {
      id: 'scopes',
      title: 'Scopes',
      type: 'short-input',
      placeholder: 'builds, functions, runtime, post-processing',
      condition: { field: 'operation', value: ENV_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'isSecret',
      title: 'Secret',
      type: 'switch',
      condition: { field: 'operation', value: ENV_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'valueId',
      title: 'Value ID',
      type: 'short-input',
      placeholder: 'Value ID from Get Environment Variable',
      condition: { field: 'operation', value: 'netlify_delete_env_var_value' },
      required: { field: 'operation', value: 'netlify_delete_env_var_value' },
    },
    {
      id: 'envSiteId',
      title: 'Site ID',
      type: 'short-input',
      placeholder: 'Leave empty for team-level variables',
      condition: { field: 'operation', value: ENV_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'contextName',
      title: 'Deploy Context',
      type: 'dropdown',
      options: [
        { label: 'Any', id: '' },
        { label: 'All contexts', id: 'all' },
        { label: 'Production', id: 'production' },
        { label: 'Deploy previews', id: 'deploy-preview' },
        { label: 'Branch deploys', id: 'branch-deploy' },
        { label: 'Local development', id: 'dev' },
        { label: 'Dev server', id: 'dev-server' },
      ],
      condition: { field: 'operation', value: 'netlify_list_env_vars' },
      mode: 'advanced',
    },
    {
      id: 'scope',
      title: 'Scope',
      type: 'dropdown',
      options: [
        { label: 'Any', id: '' },
        { label: 'Builds', id: 'builds' },
        { label: 'Functions', id: 'functions' },
        { label: 'Runtime', id: 'runtime' },
        { label: 'Post-processing', id: 'post-processing' },
      ],
      condition: { field: 'operation', value: 'netlify_list_env_vars' },
      mode: 'advanced',
    },
    {
      id: 'formId',
      title: 'Form ID',
      type: 'short-input',
      placeholder: 'Form ID from List Forms',
      condition: { field: 'operation', value: FORM_ID_OPERATIONS },
      required: { field: 'operation', value: FORM_ID_OPERATIONS },
    },
    {
      id: 'spam',
      title: 'Spam Only',
      type: 'switch',
      condition: { field: 'operation', value: SUBMISSION_LIST_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'submissionId',
      title: 'Submission ID',
      type: 'short-input',
      placeholder: 'Enter submission ID',
      condition: { field: 'operation', value: 'netlify_delete_submission' },
      required: { field: 'operation', value: 'netlify_delete_submission' },
    },
    {
      id: 'zoneName',
      title: 'Domain',
      type: 'short-input',
      placeholder: 'example.com',
      condition: { field: 'operation', value: 'netlify_create_dns_zone' },
      required: { field: 'operation', value: 'netlify_create_dns_zone' },
    },
    {
      id: 'zoneSiteId',
      title: 'Site ID',
      type: 'short-input',
      placeholder: 'Site to associate with the zone',
      condition: { field: 'operation', value: 'netlify_create_dns_zone' },
      mode: 'advanced',
    },
    {
      id: 'zoneId',
      title: 'DNS Zone ID',
      type: 'short-input',
      placeholder: 'Zone ID from List DNS Zones',
      condition: { field: 'operation', value: ZONE_ID_OPERATIONS },
      required: { field: 'operation', value: ZONE_ID_OPERATIONS },
    },
    {
      id: 'dnsRecordId',
      title: 'DNS Record ID',
      type: 'short-input',
      placeholder: 'Record ID from List DNS Records',
      condition: { field: 'operation', value: DNS_RECORD_ID_OPERATIONS },
      required: { field: 'operation', value: DNS_RECORD_ID_OPERATIONS },
    },
    {
      id: 'type',
      title: 'Record Type',
      type: 'dropdown',
      options: [
        { label: 'A', id: 'A' },
        { label: 'AAAA', id: 'AAAA' },
        { label: 'CAA', id: 'CAA' },
        { label: 'CNAME', id: 'CNAME' },
        { label: 'MX', id: 'MX' },
        { label: 'NS', id: 'NS' },
        { label: 'SPF', id: 'SPF' },
        { label: 'SRV', id: 'SRV' },
        { label: 'TXT', id: 'TXT' },
      ],
      value: () => 'A',
      condition: { field: 'operation', value: 'netlify_create_dns_record' },
      required: { field: 'operation', value: 'netlify_create_dns_record' },
    },
    {
      id: 'hostname',
      title: 'Hostname',
      type: 'short-input',
      placeholder: 'www.example.com',
      condition: { field: 'operation', value: 'netlify_create_dns_record' },
      required: { field: 'operation', value: 'netlify_create_dns_record' },
    },
    {
      id: 'recordValue',
      title: 'Record Value',
      type: 'short-input',
      placeholder: '192.0.2.1 or target.example.com',
      condition: { field: 'operation', value: 'netlify_create_dns_record' },
      required: { field: 'operation', value: 'netlify_create_dns_record' },
    },
    {
      id: 'ttl',
      title: 'TTL (seconds)',
      type: 'short-input',
      placeholder: '3600',
      condition: { field: 'operation', value: 'netlify_create_dns_record' },
      mode: 'advanced',
    },
    {
      id: 'priority',
      title: 'Priority',
      type: 'short-input',
      placeholder: '10',
      condition: {
        field: 'operation',
        value: 'netlify_create_dns_record',
        and: { field: 'type', value: ['MX', 'SRV'] },
      },
    },
    {
      id: 'weight',
      title: 'Weight',
      type: 'short-input',
      placeholder: '5',
      condition: { field: 'operation', value: 'netlify_create_dns_record', and: SRV_RECORD_FIELDS },
    },
    {
      id: 'port',
      title: 'Port',
      type: 'short-input',
      placeholder: '443',
      condition: { field: 'operation', value: 'netlify_create_dns_record', and: SRV_RECORD_FIELDS },
    },
    {
      id: 'flag',
      title: 'Flag',
      type: 'short-input',
      placeholder: '0',
      condition: {
        field: 'operation',
        value: 'netlify_create_dns_record',
        and: { field: 'type', value: 'CAA' },
      },
    },
    {
      id: 'tag',
      title: 'Tag',
      type: 'short-input',
      placeholder: 'issue',
      condition: {
        field: 'operation',
        value: 'netlify_create_dns_record',
        and: { field: 'type', value: 'CAA' },
      },
    },
    {
      id: 'deployKeyId',
      title: 'Deploy Key ID',
      type: 'short-input',
      placeholder: 'Enter deploy key ID',
      condition: { field: 'operation', value: DEPLOY_KEY_ID_OPERATIONS },
      required: { field: 'operation', value: DEPLOY_KEY_ID_OPERATIONS },
    },
    {
      id: 'page',
      title: 'Page',
      type: 'short-input',
      placeholder: '1',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'perPage',
      title: 'Per Page',
      type: 'short-input',
      placeholder: '1 to 100 (defaults to 100)',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
      mode: 'advanced',
    },
  ],
  tools: {
    access: [
      'netlify_list_sites',
      'netlify_get_site',
      'netlify_create_site',
      'netlify_update_site',
      'netlify_delete_site',
      'netlify_purge_cache',
      'netlify_list_deploys',
      'netlify_get_deploy',
      'netlify_cancel_deploy',
      'netlify_restore_deploy',
      'netlify_rollback_deploy',
      'netlify_lock_deploy',
      'netlify_unlock_deploy',
      'netlify_delete_deploy',
      'netlify_list_builds',
      'netlify_get_build',
      'netlify_start_build',
      'netlify_get_build_status',
      'netlify_list_build_hooks',
      'netlify_create_build_hook',
      'netlify_delete_build_hook',
      'netlify_list_env_vars',
      'netlify_get_env_var',
      'netlify_create_env_var',
      'netlify_update_env_var',
      'netlify_set_env_var_value',
      'netlify_delete_env_var',
      'netlify_delete_env_var_value',
      'netlify_list_forms',
      'netlify_delete_form',
      'netlify_list_form_submissions',
      'netlify_list_site_submissions',
      'netlify_delete_submission',
      'netlify_list_dns_zones',
      'netlify_get_dns_zone',
      'netlify_create_dns_zone',
      'netlify_delete_dns_zone',
      'netlify_list_dns_records',
      'netlify_get_dns_record',
      'netlify_create_dns_record',
      'netlify_delete_dns_record',
      'netlify_list_deploy_keys',
      'netlify_get_deploy_key',
      'netlify_create_deploy_key',
      'netlify_delete_deploy_key',
      'netlify_get_current_user',
      'netlify_list_accounts',
      'netlify_get_account',
    ],
    config: {
      tool: (params) => params.operation,
      params: (params, context?: BlockToolParamsContext) =>
        operationFields(mapperOperation(params, context), params, context),
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Saved Netlify credential ID' },
    siteId: { type: 'string', description: 'Site ID or domain' },
    deployId: { type: 'string', description: 'Deploy ID' },
    buildId: { type: 'string', description: 'Build ID' },
    accountId: { type: 'string', description: 'Team (account) ID' },
    accountSlug: { type: 'string', description: 'Team slug to create the site or DNS zone in' },
    teamSlugFilter: { type: 'string', description: 'Team slug to list from' },
    name: { type: 'string', description: 'Site name' },
    siteNameFilter: { type: 'string', description: 'Site name filter' },
    filter: { type: 'string', description: 'Sites to list: all, owner or guest' },
    customDomain: { type: 'string', description: 'Custom domain' },
    domainAliases: { type: 'json', description: 'Domain aliases' },
    forceSsl: {
      type: 'string',
      description: 'Redirect HTTP to HTTPS: true, false, or empty to leave as is',
    },
    password: { type: 'string', description: 'Site password' },
    repo: { type: 'json', description: 'Repository and build settings' },
    configureDns: { type: 'boolean', description: 'Configure Netlify DNS' },
    cacheTags: { type: 'json', description: 'Cache tags to purge' },
    state: { type: 'string', description: 'Deploy state filter' },
    deployBranch: { type: 'string', description: 'Deploy branch filter' },
    production: { type: 'boolean', description: 'Only production deploys' },
    deployPreviews: { type: 'boolean', description: 'Only deploy previews' },
    latestPublished: { type: 'boolean', description: 'Only the latest published deploy' },
    sha: { type: 'string', description: 'Build commit SHA filter' },
    branch: { type: 'string', description: 'Branch to build' },
    commitSha: { type: 'string', description: 'Commit SHA to build' },
    reviewId: { type: 'number', description: 'Pull request number' },
    buildTitle: { type: 'string', description: 'Build title' },
    clearCache: { type: 'boolean', description: 'Clear the build cache' },
    draft: { type: 'boolean', description: 'Create a draft deploy' },
    image: { type: 'string', description: 'Build image tag' },
    templateId: { type: 'string', description: 'Build template ID' },
    title: { type: 'string', description: 'Build hook name' },
    buildHookId: { type: 'string', description: 'Build hook ID' },
    key: { type: 'string', description: 'Environment variable name' },
    newKey: { type: 'string', description: 'New environment variable name' },
    value: { type: 'string', description: 'Environment variable value' },
    context: { type: 'string', description: 'Deploy context of the value' },
    contextParameter: { type: 'string', description: 'Branch name for the branch context' },
    values: { type: 'json', description: 'Values by deploy context' },
    scopes: { type: 'json', description: 'Environment variable scopes' },
    isSecret: { type: 'boolean', description: 'Make the variable secret' },
    valueId: { type: 'string', description: 'Environment variable value ID' },
    envSiteId: { type: 'string', description: 'Site ID for site-level variables' },
    contextName: { type: 'string', description: 'Deploy context filter' },
    scope: { type: 'string', description: 'Scope filter' },
    formId: { type: 'string', description: 'Form ID' },
    submissionId: { type: 'string', description: 'Submission ID' },
    spam: { type: 'boolean', description: 'List spam submissions instead of verified ones' },
    zoneName: { type: 'string', description: 'DNS zone domain' },
    zoneSiteId: { type: 'string', description: 'Site to associate with the DNS zone' },
    zoneId: { type: 'string', description: 'DNS zone ID' },
    dnsRecordId: { type: 'string', description: 'DNS record ID' },
    type: { type: 'string', description: 'DNS record type' },
    hostname: { type: 'string', description: 'DNS record hostname' },
    recordValue: { type: 'string', description: 'DNS record value' },
    ttl: { type: 'number', description: 'DNS record TTL in seconds' },
    priority: { type: 'number', description: 'DNS record priority' },
    weight: { type: 'number', description: 'SRV record weight' },
    port: { type: 'number', description: 'SRV record port' },
    flag: { type: 'number', description: 'CAA record flag' },
    tag: { type: 'string', description: 'CAA record tag' },
    deployKeyId: { type: 'string', description: 'Deploy key ID' },
    page: { type: 'number', description: 'Page number' },
    perPage: { type: 'number', description: 'Items per page' },
  },
  outputs: {
    sites: {
      type: 'json',
      description:
        'Sites (id, name, state, url, sslUrl, adminUrl, customDomain, accountSlug, publishedDeploy, buildSettings, createdAt, updatedAt)',
      condition: { field: 'operation', value: 'netlify_list_sites' },
    },
    site: {
      type: 'json',
      description:
        'Site (id, name, state, plan, url, sslUrl, adminUrl, customDomain, domainAliases, forceSsl, accountId, accountSlug, publishedDeploy, buildSettings)',
      condition: {
        field: 'operation',
        value: ['netlify_get_site', 'netlify_create_site', 'netlify_update_site'],
      },
    },
    deploys: {
      type: 'json',
      description:
        'Deploys (id, siteId, buildId, state, branch, commitRef, context, title, deploySslUrl, errorMessage, locked, createdAt, publishedAt)',
      condition: { field: 'operation', value: 'netlify_list_deploys' },
    },
    deploy: {
      type: 'json',
      description:
        'Deploy (id, siteId, buildId, state, branch, commitRef, commitUrl, context, title, deployUrl, deploySslUrl, reviewId, draft, locked, errorMessage, createdAt, publishedAt)',
      condition: {
        field: 'operation',
        value: [
          'netlify_get_deploy',
          'netlify_cancel_deploy',
          'netlify_restore_deploy',
          'netlify_lock_deploy',
          'netlify_unlock_deploy',
        ],
      },
    },
    builds: {
      type: 'json',
      description: 'Builds (id, deployId, sha, done, error, createdAt)',
      condition: { field: 'operation', value: 'netlify_list_builds' },
    },
    build: {
      type: 'json',
      description: 'Build (id, deployId, sha, done, error, createdAt)',
      condition: { field: 'operation', value: ['netlify_get_build', 'netlify_start_build'] },
    },
    buildStatus: {
      type: 'json',
      description:
        'Team build status (active, pendingConcurrency, enqueued, buildCount, minutes {current, previous, includedMinutes, periodStartDate, periodEndDate})',
      condition: { field: 'operation', value: 'netlify_get_build_status' },
    },
    buildHooks: {
      type: 'json',
      description: 'Build hooks (id, title, branch, url, siteId, createdAt)',
      condition: { field: 'operation', value: 'netlify_list_build_hooks' },
    },
    buildHook: {
      type: 'json',
      description: 'Build hook (id, title, branch, url, siteId, createdAt)',
      condition: { field: 'operation', value: 'netlify_create_build_hook' },
    },
    envVars: {
      type: 'json',
      description:
        'Environment variables (key, scopes, values [{id, value, context, contextParameter}], isSecret, updatedAt, updatedBy)',
      condition: { field: 'operation', value: 'netlify_list_env_vars' },
    },
    envVar: {
      type: 'json',
      description:
        'Environment variable (key, scopes, values [{id, value, context, contextParameter}], isSecret, updatedAt, updatedBy)',
      condition: {
        field: 'operation',
        value: [
          'netlify_get_env_var',
          'netlify_create_env_var',
          'netlify_update_env_var',
          'netlify_set_env_var_value',
        ],
      },
    },
    forms: {
      type: 'json',
      description: 'Forms (id, siteId, name, paths, submissionCount, fields, createdAt)',
      condition: { field: 'operation', value: 'netlify_list_forms' },
    },
    submissions: {
      type: 'json',
      description:
        'Form submissions (id, number, email, name, firstName, lastName, company, summary, body, data, createdAt, siteUrl)',
      condition: {
        field: 'operation',
        value: SUBMISSION_LIST_OPERATIONS,
      },
    },
    dnsZones: {
      type: 'json',
      description:
        'DNS zones (id, name, domain, accountSlug, siteId, dnsServers, records, createdAt, updatedAt)',
      condition: { field: 'operation', value: 'netlify_list_dns_zones' },
    },
    dnsZone: {
      type: 'json',
      description:
        'DNS zone (id, name, domain, accountSlug, siteId, dnsServers, supportedRecordTypes, records, createdAt, updatedAt)',
      condition: {
        field: 'operation',
        value: ['netlify_get_dns_zone', 'netlify_create_dns_zone'],
      },
    },
    dnsRecords: {
      type: 'json',
      description:
        'DNS records (id, hostname, type, value, ttl, priority, dnsZoneId, siteId, flag, tag, managed)',
      condition: { field: 'operation', value: 'netlify_list_dns_records' },
    },
    dnsRecord: {
      type: 'json',
      description:
        'DNS record (id, hostname, type, value, ttl, priority, dnsZoneId, siteId, flag, tag, managed)',
      condition: {
        field: 'operation',
        value: ['netlify_get_dns_record', 'netlify_create_dns_record'],
      },
    },
    deployKeys: {
      type: 'json',
      description: 'Deploy keys (id, publicKey, createdAt)',
      condition: { field: 'operation', value: 'netlify_list_deploy_keys' },
    },
    deployKey: {
      type: 'json',
      description: 'Deploy key (id, publicKey, createdAt)',
      condition: {
        field: 'operation',
        value: ['netlify_get_deploy_key', 'netlify_create_deploy_key'],
      },
    },
    user: {
      type: 'json',
      description:
        'Current user (id, uid, fullName, email, avatarUrl, siteCount, createdAt, lastLogin, loginProviders)',
      condition: { field: 'operation', value: 'netlify_get_current_user' },
    },
    accounts: {
      type: 'json',
      description:
        'Teams (id, name, slug, type, typeName, billingEmail, ownerIds, rolesAllowed, capabilities, createdAt)',
      condition: { field: 'operation', value: 'netlify_list_accounts' },
    },
    account: {
      type: 'json',
      description:
        'Team (id, name, slug, type, typeName, billingName, billingEmail, billingPeriod, ownerIds, rolesAllowed, capabilities {sites, collaborators})',
      condition: { field: 'operation', value: 'netlify_get_account' },
    },
    nextPage: {
      type: 'number',
      description: 'Next page number; null on the last page',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
    },
    deleted: {
      type: 'boolean',
      description: 'Whether the item was deleted',
      condition: {
        field: 'operation',
        value: [
          'netlify_delete_site',
          'netlify_delete_deploy',
          'netlify_delete_build_hook',
          'netlify_delete_env_var',
          'netlify_delete_env_var_value',
          'netlify_delete_form',
          'netlify_delete_submission',
          'netlify_delete_dns_zone',
          'netlify_delete_dns_record',
          'netlify_delete_deploy_key',
        ],
      },
    },
    purged: {
      type: 'boolean',
      description: 'Whether the cache purge was queued',
      condition: { field: 'operation', value: 'netlify_purge_cache' },
    },
    rolledBack: {
      type: 'boolean',
      description: 'Whether Netlify accepted the rollback',
      condition: { field: 'operation', value: 'netlify_rollback_deploy' },
    },
  },
}

export const NetlifyBlockMeta = {
  tags: ['cloud', 'ci-cd', 'forms'],
  url: 'https://www.netlify.com',
  templates: [
    {
      icon: NetlifyIcon,
      title: 'Netlify failed deploy alerts',
      prompt:
        'Build a scheduled workflow that runs every 15 minutes, lists the latest Netlify deploys for each production site, and posts any deploy in the error state to Slack with the branch, commit, error message, and a link to the deploy. Skip deploys already reported by keeping their IDs in a Sim table.',
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'engineering',
      tags: ['monitoring', 'ci-cd'],
      alsoIntegrations: ['slack'],
      featured: true,
    },
    {
      icon: NetlifyIcon,
      title: 'Rebuild on CMS publish',
      prompt:
        'Build a workflow triggered by a webhook from my headless CMS that starts a Netlify production build with a title naming the content that changed, waits by checking the build until it is done, and posts the result and deploy URL to Slack.',
      modules: ['workflows'],
      category: 'engineering',
      tags: ['automation', 'ci-cd'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: NetlifyIcon,
      title: 'Form submissions to a table',
      prompt:
        'Create a scheduled workflow that lists new Netlify form submissions for my site page by page, stops at the last submission already saved, and adds each new one to a Sim table with the form fields, email, and submission time.',
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'marketing',
      tags: ['forms', 'sync'],
    },
    {
      icon: NetlifyIcon,
      title: 'Netlify spam cleanup',
      prompt:
        'Build a daily workflow where an agent reads the latest Netlify form submissions, classifies each as a real inquiry or spam from its fields, deletes the spam submissions, and emails a summary of what it removed and what it kept.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['forms', 'automation'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: NetlifyIcon,
      title: 'Roll back a bad release',
      prompt:
        'Build a workflow that, when my uptime check reports the production site is down right after a deploy, rolls the Netlify site back to the previous production deploy, locks it so the next deploy does not publish automatically, and opens an incident message in Slack with the deploy IDs involved.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['incident-management', 'ci-cd'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: NetlifyIcon,
      title: 'Environment variable sync',
      prompt:
        'Create a workflow that reads environment variables from a Sim table with a name, value, and deploy context on each row, and creates or updates each one on my Netlify team so every site gets the same configuration. Report which variables changed.',
      modules: ['tables', 'workflows'],
      category: 'engineering',
      tags: ['automation', 'sync'],
    },
    {
      icon: NetlifyIcon,
      title: 'Weekly Netlify site report',
      prompt:
        'Build a weekly workflow that lists every Netlify site in my team, reads each site’s recent deploys and the team’s build minutes, and has an agent write a short report of failed deploys, sites that have not deployed in a month, and build minutes used. Post it to Slack.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['reporting', 'ci-cd'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: NetlifyIcon,
      title: 'Netlify DNS audit',
      prompt:
        'Create a monthly workflow that lists my Netlify DNS zones and their records, and has an agent flag records that point at IP addresses outside an approved list from a Sim table, duplicate records, and zones with errors. Save the findings to a table.',
      modules: ['scheduled', 'agent', 'tables', 'workflows'],
      category: 'operations',
      tags: ['cloud', 'monitoring'],
    },
  ],
  skills: [
    {
      name: 'start-netlify-build',
      description:
        'Start a Netlify build for a site after content or code changes and report when it finishes.',
      content:
        '# Start Netlify Build\n\nRebuild a site when its content or code changes.\n\n## Steps\n1. Identify the site by ID or domain, such as mysite.netlify.app.\n2. Start a build. Leave the branch empty for production, set a branch for a branch deploy, or a pull request number for a deploy preview. Add a title that says what changed.\n3. Use the returned build ID with Get Build until done is true, or read the deploy with Get Deploy.\n4. Report the deploy state, and the error message if it failed.\n\n## Output\nThe build ID, its deploy ID, and whether it succeeded.\n\nReference: https://docs.netlify.com/api-and-cli-guides/api-guides/get-started-with-api/',
    },
    {
      name: 'check-netlify-deploys',
      description: 'Check recent Netlify deploys for a site and explain any that failed.',
      content:
        '# Check Netlify Deploys\n\nFind out whether a site’s recent deploys succeeded.\n\n## Steps\n1. List the site’s deploys, optionally only production ones or one branch.\n2. Group them by state: ready, building, error and others.\n3. For each failed deploy, read it to get the branch, commit, and error message.\n4. Follow nextPage only when older deploys are needed.\n\n## Output\nA short summary of recent deploys with the failures and their causes.\n\nReference: https://open-api.netlify.com/#tag/deploy/operation/listSiteDeploys',
    },
    {
      name: 'roll-back-netlify-site',
      description:
        'Put a previous Netlify deploy back live when the current one is broken, and stop new deploys from publishing.',
      content:
        '# Roll Back Netlify Site\n\nRecover quickly from a bad release.\n\n## Steps\n1. List the site’s production deploys and pick the last ready one before the bad deploy.\n2. Restore that deploy so it becomes the live version, or roll back to the deploy the current one replaced.\n3. Lock the restored deploy if new deploys should not publish until the problem is fixed.\n4. Unlock it once a fixed deploy is ready.\n\n## Output\nThe restored deploy ID, its URL, and whether publishing is locked.\n\nReference: https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/',
    },
    {
      name: 'export-netlify-form-submissions',
      description: 'Collect Netlify form submissions and save or forward them, page by page.',
      content:
        '# Export Netlify Form Submissions\n\nMove form submissions into a table, CRM, or inbox.\n\n## Steps\n1. List the site’s forms to find the form ID and its fields.\n2. List the form’s submissions, up to 100 per page, following nextPage until you reach submissions you already have.\n3. Save each submission’s data, email, name, and created time.\n4. Delete submissions only when asked, for example spam or an erasure request.\n\n## Output\nThe number of submissions exported and any skipped.\n\nReference: https://docs.netlify.com/manage/forms/submissions/',
    },
    {
      name: 'manage-netlify-environment-variables',
      description:
        'Read, create, and update Netlify environment variables for a team or site by deploy context.',
      content:
        '# Manage Netlify Environment Variables\n\nKeep build and runtime configuration correct across deploy contexts.\n\n## Steps\n1. List the team’s variables, or a site’s, to see what exists.\n2. Create a missing variable with a value for each context, such as production and deploy-preview.\n3. Use Set Value to change one context without touching the others, or Update to replace all of a variable’s values.\n4. Mark keys and tokens as secret. Only the local development values of a secret variable can be read back.\n5. Start a build afterwards so the new values take effect.\n\n## Output\nThe variables created or changed, by context.\n\nReference: https://docs.netlify.com/build/environment-variables/get-started/',
    },
    {
      name: 'purge-netlify-cache',
      description:
        'Clear a Netlify site’s CDN cache, or only the responses with given cache tags, after content changes.',
      content:
        '# Purge Netlify Cache\n\nMake content changes visible without a new deploy.\n\n## Steps\n1. Identify the site ID.\n2. Purge by cache tags when only some content changed; purge the whole site otherwise.\n3. The purge is queued and spreads across the CDN over a short time; there is nothing to poll.\n\n## Output\nConfirmation that the purge was queued and which tags it covered.\n\nReference: https://docs.netlify.com/build/caching/caching-overview/',
    },
    {
      name: 'audit-netlify-dns',
      description: 'Review the records in Netlify DNS zones for mistakes and stale entries.',
      content:
        '# Audit Netlify DNS\n\nFind DNS records that need attention.\n\n## Steps\n1. List the team’s DNS zones and note any zone errors.\n2. List each zone’s records.\n3. Flag duplicate records, records pointing at unexpected addresses, and unmanaged records that may be stale.\n4. Add or delete records only when asked.\n\n## Output\nA list of findings by zone and record.\n\nReference: https://docs.netlify.com/manage/domains/set-up-netlify-dns/',
    },
  ],
} as const satisfies BlockMeta
