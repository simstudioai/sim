/**
 * PostHog product analytics event catalog.
 *
 * Type-only module — zero runtime overhead. All event names and property shapes
 * are defined here as a single source of truth for compile-time safety at every
 * capture call site.
 */

import type { AttributionProperties } from '@/lib/analytics/attribution'

/**
 * Where a write to a workflow's graph came from. `canvas` is the web or desktop
 * editor (its live edits are counted by the realtime server), `api` the HTTP
 * APIs, `cli` the Sim CLI, `mcp` the Sim MCP server, `copilot` the in-app
 * agent, and `import`, `duplicate` and `fork` the doors that copy a workflow in.
 */
export type WorkflowWriteSource =
  | 'canvas'
  | 'copilot'
  | 'cli'
  | 'api'
  | 'mcp'
  | 'import'
  | 'duplicate'
  | 'fork'

export interface PostHogEventMap {
  user_created: {
    auth_method: 'email' | 'oauth' | 'sso'
    provider?: string
  } & AttributionProperties

  /**
   * PostHog's reserved page-view event, sent by hand on marketing routes because
   * `capture_pageview` is off app-wide. Its URL properties come from the browser.
   */
  $pageview: Record<string, never>

  landing_page_viewed: Record<string, never>

  landing_cta_clicked: {
    label: string
    section:
      | 'hero'
      | 'navbar'
      | 'footer_cta'
      | 'pricing'
      | 'features'
      | 'collaboration'
      | 'templates'
      | 'landing_preview'
      | 'integrations'
    destination: 'auth_modal' | 'demo_modal' | '/signup' | '/login' | '/workspace' | (string & {})
  }

  /**
   * A sign-in left for an identity provider. Paired with `user_created`
   * (server) to measure drop-off at the provider's consent screen. SSO serves
   * both sign-in and sign-up, so it carries no `view`.
   */
  external_sign_in_started: {
    provider: 'github' | 'google' | 'microsoft' | 'sso'
    view?: 'login' | 'signup'
    surface: 'auth_page' | 'auth_modal' | 'sso_page'
  }

  auth_modal_opened: {
    view: 'login' | 'signup'
    source:
      | 'hero'
      | 'navbar'
      | 'mobile_navbar'
      | 'footer_cta'
      | 'pricing'
      | 'features'
      | 'collaboration'
      | 'landing_preview'
      | 'integrations'
  }

  landing_demo_request_submitted: {
    company_size: string
  }

  landing_demo_booked: Record<string, never>

  landing_contact_submitted: {
    topic: string
  }

  landing_prompt_submitted: Record<string, never>

  login_page_viewed: Record<string, never>

  signup_page_viewed: Record<string, never>

  signup_failed: {
    error_code: string
  }

  subscription_created: {
    plan: string
    status: string
    reference_id: string
  }

  subscription_cancelled: {
    plan: string
    reference_id: string
  }

  subscription_changed: {
    from_plan: string
    to_plan: string
    interval: string
  }

  workspace_created: {
    workspace_id: string
    name: string
    workspace_mode?: string
    organization_id?: string | null
  }

  workspace_member_invited: {
    workspace_id: string
    invitee_role: string
    membership_intent?: string
  }

  workspace_member_added: {
    workspace_id: string
    member_role: string
  }

  workspace_member_removed: {
    workspace_id: string
    is_self_removal: boolean
  }

  workspace_member_role_changed: {
    workspace_id: string
    new_role: string
  }

  workflow_created: {
    workflow_id: string
    workspace_id: string
    name: string
    source?: WorkflowWriteSource
  }

  workflow_deployed: {
    workflow_id: string
    workspace_id: string
  }

  /** `block_types` is a comma-separated deduped list of block types that ran. */
  workflow_executed: {
    workflow_id: string
    workspace_id: string
    trigger_type: string
    success: boolean
    block_count: number
    block_types: string
    duration_ms: number
  }

  workflow_execution_failed: {
    workflow_id: string
    workspace_id: string
    trigger_type: string
    error_message: string
  }

  workflow_duplicated: {
    source_workflow_id: string
    new_workflow_id: string
    workspace_id: string
  }

  workflow_deleted: {
    workflow_id: string
    workspace_id: string
  }

  workflow_deployment_reverted: {
    workflow_id: string
    workspace_id: string
    version: string
  }

  workflow_execution_cancelled: {
    workflow_id: string
    workspace_id: string
  }

  workflow_undeployed: {
    workflow_id: string
    workspace_id: string
  }

  workflow_restored: {
    workflow_id: string
    workspace_id: string
  }

  workflow_public_api_toggled: {
    workflow_id: string
    workspace_id: string
    is_public: boolean
  }

  deployment_version_activated: {
    workflow_id: string
    workspace_id: string
    version: number
  }

  webhook_trigger_created: {
    webhook_id: string
    workflow_id: string
    workspace_id: string
    provider: string
  }

  webhook_trigger_deleted: {
    webhook_id: string
    workflow_id: string
    workspace_id: string
    provider: string
  }

  skill_created: {
    skill_id: string
    skill_name: string
    workspace_id: string
    source?: 'settings' | 'tool_input' | 'api'
  }

  skill_updated: {
    skill_id: string
    skill_name: string
    workspace_id: string
    source?: 'settings' | 'tool_input' | 'api'
  }

  skill_deleted: {
    skill_id: string
    workspace_id: string
    source?: 'settings' | 'tool_input' | 'api'
  }

  skill_shared: {
    skill_id: string
    workspace_id: string
  }

  skill_unshared: {
    skill_id: string
    workspace_id: string
  }

  workspace_deleted: {
    workspace_id: string
    workflow_count: number
  }

  notification_channel_deleted: {
    notification_id: string
    workspace_id: string
    notification_type: string
  }

  block_added: {
    block_type: string
    workflow_id: string
  }

  block_removed: {
    block_type: string
    workflow_id: string
  }

  deprecated_block_fix_clicked: {
    block_type: string
    workflow_id: string
    kind: 'block' | 'model'
  }

  knowledge_base_created: {
    knowledge_base_id: string
    workspace_id: string
    name: string
  }

  knowledge_base_document_uploaded: {
    knowledge_base_id: string
    workspace_id: string
    document_count: number
    upload_type: 'single' | 'bulk'
  }

  knowledge_base_connector_added: {
    knowledge_base_id: string
    workspace_id?: string
    organization_id?: string
    connector_type: string
    sync_interval_minutes: number
  }

  knowledge_base_connector_removed: {
    knowledge_base_id: string
    workspace_id: string
    connector_type: string
    documents_deleted: number
  }

  knowledge_base_connector_synced: {
    knowledge_base_id: string
    workspace_id?: string
    organization_id?: string
    connector_type: string
  }

  knowledge_base_opened: {
    knowledge_base_id: string
    knowledge_base_name: string
  }

  file_uploaded: {
    workspace_id: string
    file_type: string
  }

  file_deleted: {
    workspace_id: string
  }

  file_renamed: {
    workspace_id: string
  }

  file_comment_created: {
    workspace_id: string
    mention_count: number
  }

  file_comment_replied: {
    workspace_id: string
    mention_count: number
  }

  file_comment_resolved: {
    workspace_id: string
    resolved: boolean
  }

  file_person_mentioned: {
    workspace_id: string
  }

  file_moved: {
    workspace_id: string
    file_count: number
    folder_count: number
  }

  api_key_created: {
    workspace_id?: string
    key_name: string
    scope?: 'workspace' | 'personal'
    source?: 'settings' | 'deploy_modal'
    access?: 'read' | 'write'
    expires?: boolean
  }

  api_key_revoked: {
    workspace_id?: string
    key_name: string
    scope?: 'workspace' | 'personal'
  }

  mcp_server_connected: {
    workspace_id: string
    server_name: string
    transport: string
    source?: 'settings' | 'tool_input'
  }

  mcp_server_disconnected: {
    workspace_id: string
    server_name: string
    source?: 'settings' | 'tool_input'
  }

  credential_connected: {
    credential_type:
      | 'oauth'
      | 'managed_oauth'
      | 'env_workspace'
      | 'env_personal'
      | 'service_account'
      | 'personal_token'
    provider_id: string
    workspace_id: string
  }

  credential_deleted: {
    credential_type:
      | 'oauth'
      | 'managed_oauth'
      | 'env_workspace'
      | 'env_personal'
      | 'service_account'
      | 'personal_token'
    provider_id: string
    workspace_id: string
  }

  credential_shared: {
    credential_type:
      | 'oauth'
      | 'managed_oauth'
      | 'env_workspace'
      | 'env_personal'
      | 'service_account'
      | 'personal_token'
    role: 'admin' | 'member'
    workspace_id: string
  }

  credential_unshared: {
    credential_type:
      | 'oauth'
      | 'managed_oauth'
      | 'env_workspace'
      | 'env_personal'
      | 'service_account'
      | 'personal_token'
    workspace_id: string
  }

  environment_updated: {
    workspace_id?: string
    key_count: number
    scope?: 'workspace' | 'personal'
  }

  environment_deleted: {
    workspace_id?: string
    key_count: number
    scope?: 'workspace' | 'personal'
  }

  seats_provisioned: {
    organization_id: string
    previous_seats: number
    seats: number
    reason: string
  }

  copilot_chat_sent: {
    workflow_id?: string
    workspace_id?: string
    has_file_attachments: boolean
    has_contexts: boolean
    mode: string
  }

  copilot_feedback_submitted: {
    is_positive: boolean
    has_text_feedback: boolean
    has_workflow_yaml: boolean
  }

  settings_tab_viewed: {
    plane: 'account' | 'organization' | 'selfhost' | 'workspace'
    section: string
  }

  table_opened: {
    table_id: string
    workspace_id: string
  }

  table_created: {
    table_id: string
    workspace_id: string
    column_count: number
  }

  table_deleted: {
    table_id: string
    workspace_id: string
  }

  /**
   * A table-workflow run was dispatched from the grid.
   * `source` distinguishes the gesture: a single row's gutter Play (`row`),
   * a multi-row selection across every workflow column (`rows`), or a single
   * workflow column header / column-scoped selection (`column`).
   */
  table_workflow_run: {
    table_id: string
    workspace_id: string
    source: 'row' | 'rows' | 'column'
    run_mode: 'all' | 'incomplete'
    group_count: number
    /** Number of explicitly targeted rows; `null` when the run targets all rows in scope. */
    row_count: number | null
    has_limit: boolean
    /** Which workflow version the run targets; omitted when groups mix modes. */
    deployment_mode?: 'live' | 'deployed' | 'mixed'
  }

  /**
   * Running table workflows were cancelled.
   * `scope` is `all` (every running row), `row` (one row's gutter Stop), or
   * `rows` (a multi-row selection).
   */
  table_workflow_stopped: {
    table_id: string
    workspace_id: string
    scope: 'all' | 'row' | 'rows'
    /** Number of rows targeted; `null` for the `all` scope. */
    row_count: number | null
  }

  table_import_started: {
    table_id: string
    workspace_id: string
    import_id: string
    file_type: 'csv' | 'tsv'
  }

  table_import_completed: {
    table_id: string
    workspace_id: string
    import_id: string
    status: 'completed' | 'failed'
    row_count: number | null
    error_message?: string
  }

  table_exported: {
    table_id: string
    workspace_id: string
  }

  file_downloaded: {
    workspace_id?: string
    is_bulk: boolean
    file_count: number
  }

  custom_tool_saved: {
    tool_id: string
    workspace_id: string
    tool_name: string
    source?: 'settings' | 'tool_input'
  }

  custom_tool_deleted: {
    tool_id: string
    workspace_id: string
    source?: 'settings' | 'tool_input'
  }

  byok_key_added: {
    workspace_id: string
    provider_id: string
  }

  byok_key_removed: {
    workspace_id: string
    provider_id: string
  }

  organization_byok_key_added: {
    organization_id: string
    provider_id: string
  }

  organization_byok_key_removed: {
    organization_id: string
    provider_id: string
  }

  notification_channel_created: {
    workspace_id: string
    notification_type: 'webhook' | 'email' | 'slack'
    alert_rule: string | null
  }

  task_created: {
    workspace_id: string
  }

  task_renamed: {
    workspace_id: string
  }

  task_deleted: {
    workspace_id: string
  }

  task_restored: {
    workspace_id: string
  }

  task_forked: (
    | { workspace_id: string; organization_id?: never }
    | { organization_id: string; workspace_id?: never }
  ) & {
    source_chat_id: string
  }

  task_marked_unread: {
    workspace_id: string
  }

  task_pinned: {
    workspace_id: string
  }

  task_unpinned: {
    workspace_id: string
  }

  task_generation_aborted: {
    workspace_id: string
    view: 'mothership' | 'copilot'
    request_id?: string
  }

  task_message_sent: {
    workspace_id: string
    has_attachments: boolean
    has_contexts: boolean
    is_new_task: boolean
  }

  /** Pairs with `task_message_sent` via `request_id` for correlation with server-side logs. */
  task_request_started: {
    workspace_id: string
    view: 'mothership' | 'copilot'
    request_id: string
    user_message_id: string
  }

  docs_opened: {
    source: 'help_menu' | 'editor_button' | 'toolbar_context_menu'
    block_type?: string
  }

  slack_community_opened: {
    source: 'help_menu'
  }

  search_result_selected: {
    result_type:
      | 'block'
      | 'tool'
      | 'trigger'
      | 'tool_operation'
      | 'connected_account'
      | 'integration'
      | 'workflow'
      | 'workspace'
      | 'task'
      | 'table'
      | 'file'
      | 'knowledge_base'
      | 'log'
      | 'page'
      | 'action'
    query_length: number
    workspace_id: string
    /** Present when `result_type` is `action`; the id of the action that ran. */
    action_id?: string
  }

  /**
   * A home-page suggested action was clicked. `action_id` is the candidate id
   * (e.g. `integrate-gmail`).
   */
  suggested_action_clicked: {
    workspace_id: string
    kind: 'prompt' | 'integration'
    action_id: string
    label: string
    position: number
    connected_provider_count: number
  }

  suggested_actions_toggled: {
    workspace_id: string
    expanded: boolean
  }

  /**
   * A curated "suggested skill" was added to the workspace from an integration's
   * detail page. `position` is the skill's index within the integration's list.
   */
  integration_skill_added: {
    workspace_id: string
    integration_type: string
    skill_name: string
    position: number
    skill_count: number
  }

  workflow_imported: {
    workspace_id: string
    workflow_count: number
    format: 'json' | 'zip'
  }

  workflow_exported: {
    workspace_id: string
    workflow_count: number
    format: 'json' | 'zip'
  }

  folder_created: {
    workspace_id: string
    resource_type?: string
  }

  folder_deleted: {
    workspace_id: string
    resource_type?: string
  }

  folder_renamed: {
    workspace_id: string
  }

  folder_moved: {
    workspace_id: string
    file_count: number
    folder_count: number
  }

  file_bulk_deleted: {
    workspace_id: string
    file_count: number
    folder_count: number
  }

  folder_restored: {
    folder_id: string
    workspace_id: string
    resource_type?: string
  }

  logs_filter_applied: {
    filter_type: 'status' | 'workflow' | 'folder' | 'trigger' | 'time'
    workspace_id: string
  }

  knowledge_base_document_deleted: {
    knowledge_base_id: string
    workspace_id: string
  }

  workspace_logo_uploaded: {
    workspace_id: string
    file_name: string
    file_size: number
  }

  organization_created: {
    organization_id: string
    name?: string
  }

  /** Org membership lifecycle (distinct from workspace-level membership). */
  org_member_added: {
    organization_id: string
    member_role: string
  }

  org_member_removed: {
    organization_id: string
    is_self_removal: boolean
  }

  /** A member the organization's identity provider created rather than a person. */
  scim_user_provisioned: {
    organization_id: string
    created_account: boolean
  }

  org_member_role_changed: {
    organization_id: string
    new_role: string
  }

  /** Org seat count decreased (member removal / drift reconciliation). */
  seats_deprovisioned: {
    organization_id: string
    previous_seats: number
    seats: number
    reason: string
  }

  /** A workflow's edit-lock was toggled on or off. */
  workflow_lock_toggled: {
    workflow_id: string
    workspace_id?: string
    locked: boolean
  }

  /** A workflow's fork-sync exclusion ("Exclude from sync") was toggled on or off. */
  workflow_fork_sync_exclusion_toggled: {
    workflow_id: string
    workspace_id?: string
    fork_sync_excluded: boolean
  }

  /** A batch of workflows was marked or unmarked "Exclude from sync" from the Forks settings. */
  fork_excluded_workflows_updated: {
    workspace_id: string
    workflow_count: number
    fork_sync_excluded: boolean
  }

  /**
   * The lineage-wide "do new workflows sync to forks?" default was changed from the Forks
   * settings. `workspace_id` is where the admin changed it; the write fans out to the
   * whole lineage.
   */
  fork_sync_default_updated: {
    workspace_id: string
    fork_sync_new_workflows_excluded: boolean
    workspaces_updated: number
  }

  workflow_schedule_created: {
    workflow_id: string
    workspace_id: string
  }

  workflow_schedule_deleted: {
    workflow_id: string
    workspace_id: string
  }

  /**
   * The workflow editor's error boundary caught a render or effect error and
   * replaced the canvas with its fallback. `error_name` is what distinguishes
   * the failure classes (`ChunkLoadError`, `TypeError`, a thrown config error),
   * so it is the property to break down on.
   */
  workflow_canvas_crashed: {
    error_name: string
    error_message: string
    component_stack?: string
  }

  /**
   * The realtime socket has failed to connect enough times in a row to count as
   * an outage rather than a hiccup. Emitted at most once per socket instance.
   *
   * A socket that cannot connect throws nothing, so exception capture never sees
   * it. `socket_origin` separates the two causes that look identical to the
   * user: the realtime service being unreachable, and this client resolving the
   * wrong host — the latter shows up as an origin equal to the app's own.
   */
  realtime_connection_failing: {
    socket_origin: string
    expected_socket_origin_configured: boolean
    attempts: number
    reason: string
  }

  /** A stored credential's plaintext secret was deliberately retrieved via the token API. */
  credential_used: {
    credential_type:
      | 'oauth'
      | 'managed_oauth'
      | 'env_workspace'
      | 'env_personal'
      | 'service_account'
      | 'personal_token'
    provider_id: string
    workspace_id?: string
  }

  payment_succeeded: {
    plan: string
    amount: number
    currency: string
    entity_type: 'user' | 'organization'
    reference_id: string
  }

  payment_failed: {
    plan: string
    amount: number
    currency: string
    entity_type: 'user' | 'organization'
    reference_id: string
    attempt_count: number
  }

  overage_billed: {
    amount: number
    currency: string
    entity_type: 'user' | 'organization'
    reference_id: string
    settled_via: 'stripe' | 'credits'
  }

  credits_purchased: {
    amount: number
    currency: string
    entity_type: 'user' | 'organization'
    reference_id: string
  }

  charge_disputed: {
    amount: number
    currency: string
    reason: string
    status: 'opened' | 'closed'
    entity_type: 'user' | 'organization'
    reference_id: string
  }

  plan_converted: {
    organization_id: string
    from_plan: string
    to_plan: string
  }

  enterprise_subscription_created: {
    reference_id: string
    seats: number
    invoice_amount: number
    billing_interval: 'month' | 'year'
    currency: string
  }

  subscription_transferred: {
    subscription_id: string
    from_entity: 'user' | 'organization'
    to_entity: 'user' | 'organization'
  }

  /** The Code tab opened in the workflow panel. */
  code_tab_opened: {
    workflow_id: string
    workspace_id: string
  }

  /**
   * A workflow source write settled: an apply to an existing workflow, or a create. `ok: false`
   * is a refusal (`error_kind` `stale`, `rejected` or `locked`); a refused create has an empty
   * `workflow_id`.
   */
  workflow_source_applied: {
    workflow_id: string
    workspace_id: string
    source: WorkflowWriteSource
    operation: 'apply' | 'create'
    ok: boolean
    /** How many blocks, connections and variables the write added, removed or changed. */
    ops: number
    error_kind?: string
  }

  /**
   * A workflow's source was read (`workflows source get`). A read carries no client, so `source`
   * is `copilot` for a Copilot delegation and `api` for any key or token, the CLI's included.
   */
  workflow_source_read: {
    workflow_id: string
    workspace_id: string
    source: WorkflowWriteSource
  }

  /**
   * A workflow source dry run settled: every check of an apply or create, nothing written. `ok:
   * false` is a run that found errors or was refused (`error_kind` `stale`, `rejected` or
   * `locked`); `ops` counts the changes a commit would make. A dry-run create has an empty
   * `workflow_id`.
   */
  workflow_source_dry_run: {
    workflow_id: string
    workspace_id: string
    source: WorkflowWriteSource
    operation: 'apply' | 'create'
    ok: boolean
    ops: number
    error_kind?: string
  }

  /**
   * A workspace source apply settled (dry runs are not recorded). `committed` wrote every change;
   * `partial` stopped at a failed write, the changes before it committed; `refused` wrote nothing.
   * `error_kind` is `rejected` (error findings) or `busy` (another apply held the workspace) for a
   * refusal, and the failed write's diagnostic code for a partial apply. `kinds` are the resource
   * kinds with a change planned; the counts are the changes written, by action.
   */
  workspace_source_applied: {
    workspace_id: string
    source: WorkflowWriteSource
    outcome: 'committed' | 'partial' | 'refused'
    kinds: string[]
    created: number
    updated: number
    deleted: number
    error_kind?: string
  }
}

export type PostHogEventName = keyof PostHogEventMap
