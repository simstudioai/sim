import { toBooleanFromInput } from '@sim/utils/coerce'
import { PosthogIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta, SubBlockConfig } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { mapperOperation, NO_CHANGE_OPTION, noChangeOptionsUnless } from '@/blocks/utils'

/**
 * Boolean params the tools copy straight into the request body. Older workflows
 * store a switch as the text `'true'`/`'false'`, a create-or-keep dropdown holds
 * `'true'`/`'false'` or `''` (keep current), and an agent tool call can pass
 * either form; PostHog would receive the string (and `'false'` reads as truthy),
 * so each is read back to a real boolean when present, and `''` to unset.
 * `is_static` is the create-cohort copy `tools.config.tool` makes of `isStatic`.
 */
const SWITCH_PARAMS = [
  'pinned',
  'favorited',
  'active',
  'ensureExperienceContinuity',
  'isStatic',
  'is_static',
  'deleted',
  'archived',
] as const

/**
 * A boolean a create operation shares with its update, as a dropdown. Create offers True/False and
 * seeds `createDefault`; every other context leads with "Keep current" (`''`), so an update leaves
 * the stored setting alone rather than resending the create default. That includes agent tool
 * rows, whose values carry no operation: `value` seeds per operation and returns undefined without
 * one, so the editor falls back to the first option, and `dependsOn` reseeds on an operation
 * switch. A workflow that stored the old switch's `true`/`false` keeps sending it.
 */
function createOrKeepBoolean(field: {
  id: string
  title: string
  create: string
  update: string
  createDefault: boolean
}): SubBlockConfig {
  const { create, update } = field
  return {
    id: field.id,
    title: field.title,
    type: 'dropdown',
    dependsOn: ['operation'],
    options: (params) => [
      ...(params?.values.operation === create ? [] : [{ label: 'Keep current', id: '' }]),
      { label: 'True', id: 'true' },
      { label: 'False', id: 'false' },
    ],
    value: (params) =>
      params?.operation === create
        ? String(field.createDefault)
        : params?.operation === update
          ? ''
          : undefined,
    condition: { field: 'operation', value: [create, update] },
  }
}

/** Cohort membership definition, whichever of the three forms the user filled. */
const COHORT_DEFINITION_FIELD = ['filters', 'query', 'groups'] as const

export const PostHogBlock: BlockConfig = {
  type: 'posthog',
  name: 'PostHog',
  description: 'Product analytics and feature management',
  authMode: AuthMode.ApiKey,
  longDescription:
    'Capture events, query analytics, and manage people, insights, feature flags, experiments, cohorts, surveys, and dashboards. List or retrieve recordings, projects, and organizations.',
  docsLink: 'https://docs.sim.ai/integrations/posthog',
  category: 'tools',
  integrationType: IntegrationType.Analytics,
  bgColor: '#FFFFFF',
  icon: PosthogIcon,
  canvasPresentation: {
    defaultTitle: 'PostHog',
    sentences: {
      byOperation: {
        posthog_capture_event: [
          { text: 'Capture event', field: 'event', core: true },
          { text: 'for', field: 'distinctId' },
        ],
        posthog_batch_events: ['Capture a batch of events'],
        posthog_list_persons: [
          { text: 'List persons matching', field: 'search', core: true },
          { text: ', with distinct ID', field: 'distinctIdFilter' },
          { text: ', up to', field: 'limit' },
        ],
        posthog_get_person: [{ text: 'Fetch person', field: 'personId', core: true }],
        posthog_delete_person: [
          {
            text: 'Delete person',
            field: 'personId',
            core: true,
            after: 'and all their events',
          },
        ],
        posthog_query: [{ text: 'Run HogQL query', field: 'query', core: true }],
        posthog_list_insights: [
          { text: 'List insights, up to', field: 'limit', core: true },
          { text: ', starting at', field: 'offset' },
        ],
        posthog_get_insight: [{ text: 'Fetch insight', field: 'insightId', core: true }],
        posthog_create_insight: [
          { text: 'Create insight', field: 'name', core: true },
          { text: ', querying', field: 'insightQuery' },
          { text: ', on dashboards', field: 'dashboards' },
        ],
        posthog_update_insight: [
          { text: 'Update insight', field: 'insightId', core: true },
          { text: ', renaming to', field: 'name' },
          { text: ', querying', field: 'insightQuery' },
        ],
        posthog_list_dashboards: [
          { text: 'List dashboards, up to', field: 'limit', core: true },
          { text: ', starting at', field: 'offset' },
        ],
        posthog_get_dashboard: [{ text: 'Fetch dashboard', field: 'dashboardId', core: true }],
        posthog_create_dashboard: [
          { text: 'Create dashboard', field: 'name', core: true },
          { text: ', from template', field: 'useTemplate' },
          { text: ', tagged', field: 'tags' },
        ],
        posthog_list_actions: [
          { text: 'List actions, up to', field: 'limit', core: true },
          { text: ', starting at', field: 'offset' },
        ],
        posthog_list_cohorts: [
          { text: 'List cohorts, up to', field: 'limit', core: true },
          { text: ', starting at', field: 'offset' },
        ],
        posthog_get_cohort: [{ text: 'Fetch cohort', field: 'cohortId', core: true }],
        posthog_create_cohort: [
          { text: 'Create cohort', field: 'name', core: true },
          { text: ', matching', field: COHORT_DEFINITION_FIELD },
        ],
        posthog_update_cohort: [
          { text: 'Update cohort', field: 'cohortId', core: true },
          { text: ', renaming to', field: 'name' },
          { text: ', matching', field: COHORT_DEFINITION_FIELD },
        ],
        posthog_list_annotations: [
          { text: 'List annotations, up to', field: 'limit', core: true },
          { text: ', starting at', field: 'offset' },
        ],
        posthog_create_annotation: [
          { text: 'Create annotation', field: 'content', core: true },
          { text: ', dated', field: 'dateMarker' },
        ],
        posthog_list_feature_flags: [
          { text: 'List feature flags, up to', field: 'limit', core: true },
          { text: ', starting at', field: 'offset' },
        ],
        posthog_get_feature_flag: [
          { text: 'Fetch feature flag', field: 'featureFlagId', core: true },
        ],
        posthog_create_feature_flag: [
          { text: 'Create feature flag', field: 'key', core: true },
          { text: ', named', field: 'name' },
          { text: ', rolled out to', field: 'rolloutPercentage', after: 'percent of users' },
        ],
        posthog_update_feature_flag: [
          { text: 'Update feature flag', field: 'featureFlagId', core: true },
          { text: ', rolled out to', field: 'rolloutPercentage', after: 'percent of users' },
        ],
        posthog_delete_feature_flag: [
          { text: 'Delete feature flag', field: 'featureFlagId', core: true },
        ],
        posthog_evaluate_flags: [
          { text: 'Evaluate feature flags for', field: 'distinctId', core: true },
          { text: ', in groups', field: 'groups' },
        ],
        posthog_list_experiments: [
          { text: 'List experiments, up to', field: 'limit', core: true },
          { text: ', starting at', field: 'offset' },
        ],
        posthog_get_experiment: [{ text: 'Fetch experiment', field: 'experimentId', core: true }],
        posthog_create_experiment: [
          { text: 'Create experiment', field: 'name', core: true },
          { text: ', on feature flag', field: 'featureFlagKey' },
          { text: ', starting', field: 'experimentStartDate' },
        ],
        posthog_update_experiment: [
          { text: 'Update experiment', field: 'experimentId', core: true },
          { text: ', renaming to', field: 'name' },
          { text: ', ending', field: 'experimentEndDate' },
        ],
        posthog_list_surveys: [
          { text: 'List surveys, up to', field: 'limit', core: true },
          { text: ', starting at', field: 'offset' },
        ],
        posthog_get_survey: [{ text: 'Fetch survey', field: 'surveyId', core: true }],
        posthog_create_survey: [
          { text: 'Create survey', field: 'name', core: true },
          { text: ', asking', field: 'questions' },
        ],
        posthog_update_survey: [
          { text: 'Update survey', field: 'surveyId', core: true },
          { text: ', renaming to', field: 'name' },
          { text: ', asking', field: 'questions' },
        ],
        posthog_delete_survey: [{ text: 'Delete survey', field: 'surveyId', core: true }],
        posthog_list_session_recordings: [
          {
            text: 'List session recordings, up to',
            field: 'limit',
            core: true,
          },
          { text: ', starting at', field: 'offset' },
        ],
        posthog_get_session_recording: [
          { text: 'Fetch session recording', field: 'recordingId', core: true },
        ],
        posthog_list_recording_playlists: [
          {
            text: 'List recording playlists, up to',
            field: 'limit',
            core: true,
          },
          { text: ', starting at', field: 'offset' },
        ],
        posthog_list_event_definitions: [
          {
            text: 'List event definitions matching',
            field: 'search',
            core: true,
          },
          { text: ', up to', field: 'limit' },
        ],
        posthog_get_event_definition: [
          { text: 'Fetch event definition', field: 'eventDefinitionId', core: true },
        ],
        posthog_update_event_definition: [
          { text: 'Update event definition', field: 'eventDefinitionId', core: true },
          { text: ', describing it as', field: 'description' },
          { text: ', tagged', field: 'tags' },
        ],
        posthog_list_property_definitions: [
          {
            text: 'List property definitions matching',
            field: 'search',
            core: true,
          },
          { text: ', up to', field: 'limit' },
        ],
        posthog_get_property_definition: [
          { text: 'Fetch property definition', field: 'propertyDefinitionId', core: true },
        ],
        posthog_update_property_definition: [
          { text: 'Update property definition', field: 'propertyDefinitionId', core: true },
          { text: ', typed as', field: 'propertyType' },
          { text: ', tagged', field: 'tags' },
        ],
        posthog_list_projects: ['List projects in the organization'],
        posthog_get_project: [{ text: 'Fetch project', field: 'projectIdParam', core: true }],
        posthog_list_organizations: ['List accessible organizations'],
        posthog_get_organization: [
          { text: 'Fetch organization', field: 'organizationId', core: true },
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
        { label: 'Capture Event', id: 'posthog_capture_event' },
        { label: 'Batch Events', id: 'posthog_batch_events' },
        { label: 'List Persons', id: 'posthog_list_persons' },
        { label: 'Get Person', id: 'posthog_get_person' },
        { label: 'Delete Person', id: 'posthog_delete_person' },
        { label: 'Run Query (HogQL)', id: 'posthog_query' },
        { label: 'List Insights', id: 'posthog_list_insights' },
        { label: 'Get Insight', id: 'posthog_get_insight' },
        { label: 'Create Insight', id: 'posthog_create_insight' },
        { label: 'Update Insight', id: 'posthog_update_insight' },
        { label: 'List Dashboards', id: 'posthog_list_dashboards' },
        { label: 'Get Dashboard', id: 'posthog_get_dashboard' },
        { label: 'Create Dashboard', id: 'posthog_create_dashboard' },
        { label: 'List Actions', id: 'posthog_list_actions' },
        { label: 'List Cohorts', id: 'posthog_list_cohorts' },
        { label: 'Get Cohort', id: 'posthog_get_cohort' },
        { label: 'Create Cohort', id: 'posthog_create_cohort' },
        { label: 'Update Cohort', id: 'posthog_update_cohort' },
        { label: 'List Annotations', id: 'posthog_list_annotations' },
        { label: 'Create Annotation', id: 'posthog_create_annotation' },
        { label: 'List Feature Flags', id: 'posthog_list_feature_flags' },
        { label: 'Get Feature Flag', id: 'posthog_get_feature_flag' },
        { label: 'Create Feature Flag', id: 'posthog_create_feature_flag' },
        { label: 'Update Feature Flag', id: 'posthog_update_feature_flag' },
        { label: 'Delete Feature Flag', id: 'posthog_delete_feature_flag' },
        { label: 'Evaluate Flags', id: 'posthog_evaluate_flags' },
        { label: 'List Experiments', id: 'posthog_list_experiments' },
        { label: 'Get Experiment', id: 'posthog_get_experiment' },
        { label: 'Create Experiment', id: 'posthog_create_experiment' },
        { label: 'Update Experiment', id: 'posthog_update_experiment' },
        { label: 'List Surveys', id: 'posthog_list_surveys' },
        { label: 'Get Survey', id: 'posthog_get_survey' },
        { label: 'Create Survey', id: 'posthog_create_survey' },
        { label: 'Update Survey', id: 'posthog_update_survey' },
        { label: 'Delete Survey', id: 'posthog_delete_survey' },
        { label: 'List Session Recordings', id: 'posthog_list_session_recordings' },
        { label: 'Get Session Recording', id: 'posthog_get_session_recording' },
        { label: 'List Recording Playlists', id: 'posthog_list_recording_playlists' },
        { label: 'List Event Definitions', id: 'posthog_list_event_definitions' },
        { label: 'Get Event Definition', id: 'posthog_get_event_definition' },
        { label: 'Update Event Definition', id: 'posthog_update_event_definition' },
        { label: 'List Property Definitions', id: 'posthog_list_property_definitions' },
        { label: 'Get Property Definition', id: 'posthog_get_property_definition' },
        { label: 'Update Property Definition', id: 'posthog_update_property_definition' },
        { label: 'List Projects', id: 'posthog_list_projects' },
        { label: 'Get Project', id: 'posthog_get_project' },
        { label: 'List Organizations', id: 'posthog_list_organizations' },
        { label: 'Get Organization', id: 'posthog_get_organization' },
      ],
      value: () => 'posthog_capture_event',
    },

    {
      id: 'region',
      title: 'Region',
      type: 'dropdown',
      options: [
        { label: 'US Cloud', id: 'us' },
        { label: 'EU Cloud', id: 'eu' },
      ],
      value: () => 'us',
      required: {
        field: 'operation',
        value: [
          'posthog_create_feature_flag',
          'posthog_update_feature_flag',
          'posthog_delete_feature_flag',
          'posthog_get_feature_flag',
          'posthog_list_feature_flags',
          'posthog_create_experiment',
          'posthog_update_experiment',
          'posthog_get_experiment',
          'posthog_list_experiments',
          'posthog_list_property_definitions',
          'posthog_get_property_definition',
          'posthog_update_property_definition',
          'posthog_list_event_definitions',
          'posthog_get_event_definition',
          'posthog_update_event_definition',
          'posthog_list_persons',
          'posthog_get_person',
          'posthog_delete_person',
          'posthog_query',
          'posthog_list_insights',
          'posthog_get_insight',
          'posthog_create_insight',
          'posthog_update_insight',
          'posthog_list_dashboards',
          'posthog_get_dashboard',
          'posthog_create_dashboard',
          'posthog_list_actions',
          'posthog_list_cohorts',
          'posthog_get_cohort',
          'posthog_create_cohort',
          'posthog_update_cohort',
          'posthog_list_annotations',
          'posthog_create_annotation',
          'posthog_list_surveys',
          'posthog_get_survey',
          'posthog_create_survey',
          'posthog_update_survey',
          'posthog_delete_survey',
          'posthog_list_session_recordings',
          'posthog_get_session_recording',
          'posthog_list_recording_playlists',
          'posthog_list_projects',
          'posthog_get_project',
          'posthog_list_organizations',
          'posthog_get_organization',
        ],
      },
    },
    {
      id: 'host',
      title: 'Self-Hosted Host',
      type: 'short-input',
      placeholder: 'posthog.mycompany.com',
      condition: {
        field: 'operation',
        value: [
          'posthog_create_feature_flag',
          'posthog_update_feature_flag',
          'posthog_delete_feature_flag',
          'posthog_get_feature_flag',
          'posthog_list_feature_flags',
          'posthog_create_experiment',
          'posthog_update_experiment',
          'posthog_get_experiment',
          'posthog_list_experiments',
          'posthog_list_property_definitions',
          'posthog_get_property_definition',
          'posthog_update_property_definition',
          'posthog_list_event_definitions',
          'posthog_get_event_definition',
          'posthog_update_event_definition',
          'posthog_capture_event',
          'posthog_batch_events',
          'posthog_list_persons',
          'posthog_get_person',
          'posthog_delete_person',
          'posthog_query',
          'posthog_evaluate_flags',
          'posthog_list_insights',
          'posthog_get_insight',
          'posthog_create_insight',
          'posthog_update_insight',
          'posthog_list_dashboards',
          'posthog_get_dashboard',
          'posthog_create_dashboard',
          'posthog_list_actions',
          'posthog_list_cohorts',
          'posthog_get_cohort',
          'posthog_create_cohort',
          'posthog_update_cohort',
          'posthog_list_annotations',
          'posthog_create_annotation',
          'posthog_list_surveys',
          'posthog_get_survey',
          'posthog_create_survey',
          'posthog_update_survey',
          'posthog_delete_survey',
          'posthog_list_session_recordings',
          'posthog_get_session_recording',
          'posthog_list_recording_playlists',
          'posthog_list_projects',
          'posthog_get_project',
          'posthog_list_organizations',
          'posthog_get_organization',
        ],
      },
    },

    {
      id: 'projectApiKey',
      title: 'Project API Key',
      type: 'short-input',
      placeholder: 'Enter your PostHog project API key',
      password: true,
      condition: {
        field: 'operation',
        value: ['posthog_capture_event', 'posthog_batch_events', 'posthog_evaluate_flags'],
      },
      required: true,
    },
    {
      id: 'personalApiKey',
      title: 'Personal API Key',
      type: 'short-input',
      canonicalParamId: 'apiKey',
      placeholder: 'Enter your PostHog personal API key',
      password: true,
      condition: {
        field: 'operation',
        value: ['posthog_capture_event', 'posthog_batch_events', 'posthog_evaluate_flags'],
        not: true,
      },
      required: true,
    },
    {
      id: 'projectId',
      title: 'Project ID',
      type: 'short-input',
      placeholder: 'Enter your PostHog project ID',
      condition: {
        field: 'operation',
        value: [
          'posthog_capture_event',
          'posthog_batch_events',
          'posthog_evaluate_flags',
          'posthog_list_projects',
          'posthog_get_project',
          'posthog_list_organizations',
          'posthog_get_organization',
        ],
        not: true,
      },
      required: true,
    },

    {
      id: 'event',
      title: 'Event Name',
      type: 'short-input',
      placeholder: 'e.g., page_view, button_clicked',
      condition: { field: 'operation', value: 'posthog_capture_event' },
      required: true,
    },
    {
      id: 'distinctId',
      title: 'Distinct ID',
      type: 'short-input',
      placeholder: 'Unique identifier for the user',
      condition: {
        field: 'operation',
        value: ['posthog_capture_event', 'posthog_evaluate_flags'],
      },
      required: true,
    },
    {
      id: 'properties',
      title: 'Properties (JSON)',
      type: 'long-input',
      placeholder: '{"key": "value"}',
      condition: { field: 'operation', value: 'posthog_capture_event' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON object for PostHog event properties based on the user's description.

### CONTEXT
{context}

### GUIDELINES
- Return ONLY valid JSON starting with { and ending with }
- Use camelCase or snake_case consistently for property names
- Include relevant properties for analytics tracking (e.g., $browser, $device, custom properties)
- Use appropriate data types (strings, numbers, booleans, arrays)

### EXAMPLE
User: "Track a purchase event with product info and price"
Output:
{
  "product_id": "SKU-123",
  "product_name": "Premium Plan",
  "price": 99.99,
  "currency": "USD",
  "quantity": 1
}

Return ONLY the JSON object.`,
        placeholder: 'Describe the event properties...',
        generationType: 'json-object',
      },
    },
    {
      id: 'timestamp',
      title: 'Timestamp (ISO 8601)',
      type: 'short-input',
      placeholder: '2024-01-01T12:00:00Z',
      condition: { field: 'operation', value: 'posthog_capture_event' },
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SSZ (UTC timezone).
Examples:
- "now" -> Current timestamp in ISO 8601 format
- "yesterday at 3pm" -> Yesterday's date at 15:00:00Z
- "last Monday" -> Last Monday's date at 00:00:00Z

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the timestamp (e.g., "now", "yesterday at 3pm")...',
        generationType: 'timestamp',
      },
    },

    {
      id: 'groups',
      title: 'Groups (JSON)',
      type: 'long-input',
      placeholder: '{"company": "company_id_in_your_db"}',
      condition: { field: 'operation', value: 'posthog_evaluate_flags' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON object for PostHog groups based on the user's description.

### CONTEXT
{context}

### GUIDELINES
- Return ONLY valid JSON starting with { and ending with }
- Group types are keys (e.g., "company", "team", "project")
- Group IDs are values (the unique identifier in your database)
- Common group types: company, organization, team, project, workspace

### EXAMPLE
User: "Evaluate for Acme Corp company and engineering team"
Output:
{
  "company": "acme-corp-123",
  "team": "engineering"
}

Return ONLY the JSON object.`,
        placeholder: 'Describe the groups...',
        generationType: 'json-object',
      },
    },
    {
      id: 'personProperties',
      title: 'Person Properties (JSON)',
      type: 'long-input',
      placeholder: '{"email": "user@example.com", "plan": "enterprise"}',
      condition: { field: 'operation', value: 'posthog_evaluate_flags' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON object for PostHog person properties based on the user's description.

### CONTEXT
{context}

### GUIDELINES
- Return ONLY valid JSON starting with { and ending with }
- Common properties: email, name, plan, role, created_at, subscription_status
- Use appropriate data types for each property
- These properties are used for feature flag evaluation

### EXAMPLE
User: "Enterprise user from the sales team signed up last month"
Output:
{
  "email": "user@example.com",
  "plan": "enterprise",
  "department": "sales",
  "signup_date": "2024-01-15"
}

Return ONLY the JSON object.`,
        placeholder: 'Describe the person properties...',
        generationType: 'json-object',
      },
    },
    {
      id: 'groupProperties',
      title: 'Group Properties (JSON)',
      type: 'long-input',
      placeholder: '{"plan": "enterprise", "seats": 100}',
      condition: { field: 'operation', value: 'posthog_evaluate_flags' },
    },

    {
      id: 'batch',
      title: 'Batch Events (JSON Array)',
      type: 'long-input',
      placeholder: '[{"event": "page_view", "distinct_id": "user123", "properties": {...}}]',
      condition: { field: 'operation', value: 'posthog_batch_events' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON array of PostHog events for batch capture based on the user's description.

### CONTEXT
{context}

### GUIDELINES
- Return ONLY a valid JSON array starting with [ and ending with ]
- Each event object must have: event (name), distinct_id (user identifier)
- Optional: properties, timestamp
- Common events: page_view, button_clicked, form_submitted, purchase_completed

### EXAMPLE
User: "Track 3 page views for user123 on the homepage, pricing, and checkout pages"
Output:
[
  {"event": "page_view", "distinct_id": "user123", "properties": {"page": "/home"}},
  {"event": "page_view", "distinct_id": "user123", "properties": {"page": "/pricing"}},
  {"event": "page_view", "distinct_id": "user123", "properties": {"page": "/checkout"}}
]

Return ONLY the JSON array.`,
        placeholder: 'Describe the batch of events...',
        generationType: 'json-object',
      },
    },

    {
      id: 'query',
      title: 'Query',
      type: 'long-input',
      placeholder: 'HogQL query or JSON object',
      condition: {
        field: 'operation',
        value: 'posthog_query',
      },
      required: true,
    },
    {
      id: 'query',
      title: 'Query',
      type: 'long-input',
      placeholder: 'HogQL query or JSON object',
      condition: {
        field: 'operation',
        value: ['posthog_create_cohort', 'posthog_update_cohort'],
      },
    },
    {
      id: 'values',
      title: 'Query Values (JSON)',
      type: 'long-input',
      placeholder: '{"param1": "value1"}',
      condition: { field: 'operation', value: 'posthog_query' },
    },

    {
      id: 'distinctIdFilter',
      title: 'Distinct ID Filter',
      type: 'short-input',
      placeholder: 'user123',
      condition: {
        field: 'operation',
        value: 'posthog_list_persons',
      },
    },

    {
      id: 'personId',
      title: 'Person ID',
      type: 'short-input',
      placeholder: 'Person ID or UUID',
      condition: {
        field: 'operation',
        value: ['posthog_get_person', 'posthog_delete_person'],
      },
      required: true,
    },
    {
      id: 'insightId',
      title: 'Insight ID',
      type: 'short-input',
      placeholder: 'Insight ID',
      condition: {
        field: 'operation',
        value: ['posthog_get_insight', 'posthog_update_insight'],
      },
      required: true,
    },
    {
      id: 'dashboardId',
      title: 'Dashboard ID',
      type: 'short-input',
      placeholder: 'Dashboard ID',
      condition: { field: 'operation', value: 'posthog_get_dashboard' },
      required: true,
    },
    {
      id: 'pinned',
      title: 'Pinned',
      type: 'switch',
      condition: { field: 'operation', value: 'posthog_create_dashboard' },
    },
    {
      id: 'useTemplate',
      title: 'Template',
      type: 'short-input',
      placeholder: 'Product analytics',
      condition: { field: 'operation', value: 'posthog_create_dashboard' },
    },
    {
      id: 'cohortId',
      title: 'Cohort ID',
      type: 'short-input',
      placeholder: 'Cohort ID',
      condition: {
        field: 'operation',
        value: ['posthog_get_cohort', 'posthog_update_cohort'],
      },
      required: true,
    },
    {
      id: 'featureFlagId',
      title: 'Feature Flag ID',
      type: 'short-input',
      placeholder: 'Feature Flag ID',
      condition: {
        field: 'operation',
        value: [
          'posthog_get_feature_flag',
          'posthog_update_feature_flag',
          'posthog_delete_feature_flag',
        ],
      },
      required: true,
    },
    {
      id: 'experimentId',
      title: 'Experiment ID',
      type: 'short-input',
      placeholder: 'Experiment ID',
      condition: {
        field: 'operation',
        value: ['posthog_get_experiment', 'posthog_update_experiment'],
      },
      required: true,
    },
    {
      id: 'surveyId',
      title: 'Survey ID',
      type: 'short-input',
      placeholder: 'Survey ID',
      condition: {
        field: 'operation',
        value: ['posthog_get_survey', 'posthog_update_survey', 'posthog_delete_survey'],
      },
      required: true,
    },
    {
      id: 'recordingId',
      title: 'Recording ID',
      type: 'short-input',
      placeholder: 'Session Recording ID',
      condition: { field: 'operation', value: 'posthog_get_session_recording' },
      required: true,
    },
    {
      id: 'eventDefinitionId',
      title: 'Event Definition ID',
      type: 'short-input',
      placeholder: 'Event Definition ID',
      condition: {
        field: 'operation',
        value: ['posthog_get_event_definition', 'posthog_update_event_definition'],
      },
      required: true,
    },
    {
      id: 'propertyDefinitionId',
      title: 'Property Definition ID',
      type: 'short-input',
      placeholder: 'Property Definition ID',
      condition: {
        field: 'operation',
        value: ['posthog_get_property_definition', 'posthog_update_property_definition'],
      },
      required: true,
    },

    {
      id: 'name',
      title: 'Name',
      type: 'short-input',
      placeholder: 'Enter name',
      condition: {
        field: 'operation',
        value: [
          'posthog_create_insight',
          'posthog_update_insight',
          'posthog_create_cohort',
          'posthog_update_cohort',
          'posthog_create_annotation',
          'posthog_create_feature_flag',
          'posthog_update_feature_flag',
          'posthog_create_experiment',
          'posthog_update_experiment',
          'posthog_create_survey',
          'posthog_update_survey',
          'posthog_create_dashboard',
        ],
      },
    },
    {
      id: 'description',
      title: 'Description',
      type: 'long-input',
      placeholder: 'Enter description',
      condition: {
        field: 'operation',
        value: [
          'posthog_create_insight',
          'posthog_update_insight',
          'posthog_create_cohort',
          'posthog_update_cohort',
          'posthog_create_feature_flag',
          'posthog_update_feature_flag',
          'posthog_create_experiment',
          'posthog_update_experiment',
          'posthog_create_survey',
          'posthog_update_survey',
          'posthog_update_event_definition',
          'posthog_update_property_definition',
          'posthog_create_dashboard',
        ],
      },
      wandConfig: {
        enabled: true,
        prompt: `Write a clear, concise description for a PostHog resource based on the user's request.

### CONTEXT
{context}

### GUIDELINES
- Be descriptive but concise (1-3 sentences)
- Explain the purpose and use case
- Include relevant context like target audience or business goal
- Use professional language

Return ONLY the description text.`,
        placeholder: 'Describe what this resource is for...',
      },
    },

    {
      id: 'key',
      title: 'Flag Key',
      type: 'short-input',
      placeholder: 'feature_flag_key',
      condition: {
        field: 'operation',
        value: 'posthog_create_feature_flag',
      },
      required: true,
    },
    {
      id: 'key',
      title: 'Flag Key',
      type: 'short-input',
      placeholder: 'feature_flag_key',
      condition: {
        field: 'operation',
        value: 'posthog_update_feature_flag',
      },
    },
    {
      id: 'filters',
      title: 'Filters (JSON)',
      type: 'long-input',
      placeholder: '{"groups": [...]}',
      condition: {
        field: 'operation',
        value: [
          'posthog_create_feature_flag',
          'posthog_update_feature_flag',
          'posthog_create_cohort',
          'posthog_update_cohort',
          'posthog_create_experiment',
          'posthog_update_experiment',
        ],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate PostHog filters JSON based on the user's description.

### CONTEXT
{context}

### GUIDELINES
- Return ONLY valid JSON starting with { and ending with }
- Use PostHog filter structure with "groups" array
- Each group can have "properties" array with conditions
- Property conditions include: key, value, operator (exact, icontains, regex, etc.)

### EXAMPLE
User: "Target users on the enterprise plan in the US"
Output:
{
  "groups": [
    {
      "properties": [
        {"key": "plan", "value": "enterprise", "operator": "exact"},
        {"key": "$geoip_country_code", "value": "US", "operator": "exact"}
      ]
    }
  ]
}

Return ONLY the JSON object.`,
        placeholder: 'Describe the filter conditions...',
        generationType: 'json-object',
      },
    },

    {
      id: 'insightQuery',
      title: 'Query (JSON)',
      type: 'long-input',
      placeholder: '{"kind": "HogQLQuery", "query": "SELECT ..."}',
      condition: {
        field: 'operation',
        value: ['posthog_create_insight', 'posthog_update_insight'],
      },
    },
    {
      id: 'dashboards',
      title: 'Dashboard IDs (comma-separated)',
      type: 'short-input',
      placeholder: '123, 456, 789',
      condition: {
        field: 'operation',
        value: ['posthog_create_insight', 'posthog_update_insight'],
      },
    },
    {
      id: 'insightTags',
      title: 'Tags (comma-separated)',
      type: 'short-input',
      placeholder: 'analytics, revenue, important',
      condition: {
        field: 'operation',
        value: ['posthog_create_insight', 'posthog_update_insight'],
      },
    },
    {
      id: 'favorited',
      title: 'Favorited',
      type: 'switch',
      condition: { field: 'operation', value: 'posthog_update_insight' },
    },

    createOrKeepBoolean({
      id: 'active',
      title: 'Active',
      create: 'posthog_create_feature_flag',
      update: 'posthog_update_feature_flag',
      createDefault: true,
    }),
    {
      id: 'rolloutPercentage',
      title: 'Rollout Percentage',
      type: 'short-input',
      placeholder: '100',
      condition: {
        field: 'operation',
        value: ['posthog_create_feature_flag', 'posthog_update_feature_flag'],
      },
    },
    createOrKeepBoolean({
      id: 'ensureExperienceContinuity',
      title: 'Ensure Experience Continuity',
      create: 'posthog_create_feature_flag',
      update: 'posthog_update_feature_flag',
      createDefault: false,
    }),

    {
      id: 'groups',
      title: 'Groups (JSON Array)',
      type: 'long-input',
      placeholder: '[{"properties": [...]}]',
      condition: { field: 'operation', value: ['posthog_create_cohort', 'posthog_update_cohort'] },
    },
    createOrKeepBoolean({
      id: 'isStatic',
      title: 'Static Cohort',
      create: 'posthog_create_cohort',
      update: 'posthog_update_cohort',
      createDefault: false,
    }),
    {
      id: 'deleted',
      title: 'Archive Cohort',
      type: 'switch',
      condition: { field: 'operation', value: 'posthog_update_cohort' },
    },

    {
      id: 'content',
      title: 'Content',
      type: 'long-input',
      placeholder: 'Annotation content',
      condition: { field: 'operation', value: 'posthog_create_annotation' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Write annotation content for PostHog based on the user's description.

### CONTEXT
{context}

### GUIDELINES
- Be concise but informative
- Include relevant details (what happened, why it matters)
- Use clear language that team members can understand
- Mention impact if applicable (e.g., "deployed new feature", "fixed critical bug")

### EXAMPLE
User: "We deployed the new checkout flow today"
Output: Deployed new checkout flow v2.0 - simplified 5-step process to 3 steps. Expected improvement in conversion rate.

Return ONLY the annotation text.`,
        placeholder: 'Describe the annotation...',
      },
    },
    {
      id: 'dateMarker',
      title: 'Date Marker (ISO 8601)',
      type: 'short-input',
      placeholder: '2024-01-01T12:00:00Z',
      condition: { field: 'operation', value: 'posthog_create_annotation' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SSZ (UTC timezone).
Examples:
- "today" -> Today's date at 00:00:00Z
- "when we launched" -> Parse the contextual date if given, otherwise today
- "January 15th" -> 2024-01-15T00:00:00Z (or next occurrence)

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the annotation date (e.g., "today", "release date")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'scope',
      title: 'Scope',
      type: 'dropdown',
      options: [
        { label: 'Project', id: 'project' },
        { label: 'Dashboard Item', id: 'dashboard_item' },
      ],
      value: () => 'project',
      condition: { field: 'operation', value: 'posthog_create_annotation' },
    },

    {
      id: 'featureFlagKey',
      title: 'Feature Flag Key',
      type: 'short-input',
      placeholder: 'experiment_flag_key',
      condition: { field: 'operation', value: 'posthog_create_experiment' },
      required: true,
    },
    {
      id: 'parameters',
      title: 'Parameters (JSON)',
      type: 'long-input',
      placeholder: '{"minimum_detectable_effect": 5}',
      condition: {
        field: 'operation',
        value: ['posthog_create_experiment', 'posthog_update_experiment'],
      },
    },
    {
      id: 'archived',
      title: 'Archived',
      type: 'switch',
      condition: {
        field: 'operation',
        value: ['posthog_update_experiment', 'posthog_update_survey'],
      },
    },
    {
      id: 'experimentStartDate',
      title: 'Start Date (ISO 8601)',
      type: 'short-input',
      placeholder: '2024-01-01T00:00:00Z',
      condition: {
        field: 'operation',
        value: ['posthog_create_experiment', 'posthog_update_experiment'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SSZ (UTC timezone).
Examples:
- "today" -> Today's date at 00:00:00Z
- "next Monday" -> Next Monday's date at 00:00:00Z
- "beginning of next month" -> The 1st of next month at 00:00:00Z

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the experiment start date (e.g., "today", "next Monday")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'experimentEndDate',
      title: 'End Date (ISO 8601)',
      type: 'short-input',
      placeholder: '2024-12-31T23:59:59Z',
      condition: {
        field: 'operation',
        value: ['posthog_create_experiment', 'posthog_update_experiment'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SSZ (UTC timezone).
Examples:
- "in 2 weeks" -> 14 days from now at 23:59:59Z
- "end of month" -> Last day of current month at 23:59:59Z
- "end of Q1" -> March 31st at 23:59:59Z

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the experiment end date (e.g., "in 2 weeks", "end of month")...',
        generationType: 'timestamp',
      },
    },

    {
      id: 'questions',
      title: 'Questions (JSON Array)',
      type: 'long-input',
      placeholder: '[{"type": "open", "question": "What do you think?"}]',
      condition: {
        field: 'operation',
        value: 'posthog_create_survey',
      },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON array of PostHog survey questions based on the user's description.

### CONTEXT
{context}

### GUIDELINES
- Return ONLY a valid JSON array starting with [ and ending with ]
- Question types: "open" (free text), "rating" (1-5 scale), "multiple_choice", "single_choice", "link"
- Each question needs: type, question (the text)
- For choice questions, include "choices" array

### EXAMPLE
User: "NPS survey asking how likely they are to recommend and why"
Output:
[
  {"type": "rating", "question": "How likely are you to recommend us to a friend or colleague?", "scale": 10},
  {"type": "open", "question": "What is the primary reason for your score?"}
]

Return ONLY the JSON array.`,
        placeholder: 'Describe the survey questions...',
        generationType: 'json-object',
      },
    },
    {
      id: 'questions',
      title: 'Questions (JSON Array)',
      type: 'long-input',
      placeholder: '[{"type": "open", "question": "What do you think?"}]',
      condition: {
        field: 'operation',
        value: 'posthog_update_survey',
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON array of PostHog survey questions based on the user's description.

### CONTEXT
{context}

### GUIDELINES
- Return ONLY a valid JSON array starting with [ and ending with ]
- Question types: "open" (free text), "rating" (1-5 scale), "multiple_choice", "single_choice", "link"
- Each question needs: type, question (the text)
- For choice questions, include "choices" array

### EXAMPLE
User: "Customer satisfaction survey with rating and feedback"
Output:
[
  {"type": "rating", "question": "How satisfied are you with our product?", "scale": 5},
  {"type": "open", "question": "How can we improve your experience?"}
]

Return ONLY the JSON array.`,
        placeholder: 'Describe the survey questions...',
        generationType: 'json-object',
      },
    },
    {
      id: 'surveyType',
      title: 'Survey Type',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: noChangeOptionsUnless(
        ['posthog_create_survey'],
        [
          { label: 'Popover', id: 'popover' },
          { label: 'API', id: 'api' },
        ]
      ),
      value: (params) => (params?.operation === 'posthog_create_survey' ? 'popover' : undefined),
      condition: {
        field: 'operation',
        value: ['posthog_create_survey', 'posthog_update_survey'],
      },
    },
    {
      id: 'surveyStartDate',
      title: 'Start Date (ISO 8601)',
      type: 'short-input',
      placeholder: '2024-01-01T00:00:00Z',
      condition: {
        field: 'operation',
        value: ['posthog_create_survey', 'posthog_update_survey'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SSZ (UTC timezone).
Examples:
- "now" -> Current timestamp
- "tomorrow" -> Tomorrow's date at 00:00:00Z
- "next week" -> 7 days from now at 00:00:00Z

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the survey start date (e.g., "now", "tomorrow")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'surveyEndDate',
      title: 'End Date (ISO 8601)',
      type: 'short-input',
      placeholder: '2024-12-31T23:59:59Z',
      condition: {
        field: 'operation',
        value: ['posthog_create_survey', 'posthog_update_survey'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SSZ (UTC timezone).
Examples:
- "in 1 month" -> 30 days from now at 23:59:59Z
- "end of quarter" -> Last day of current quarter at 23:59:59Z
- "December 31st" -> 2024-12-31T23:59:59Z

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the survey end date (e.g., "in 1 month", "end of quarter")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'appearance',
      title: 'Appearance (JSON)',
      type: 'long-input',
      placeholder: '{"backgroundColor": "#ffffff", "position": "right"}',
      condition: {
        field: 'operation',
        value: ['posthog_create_survey', 'posthog_update_survey'],
      },
    },
    {
      id: 'conditions',
      title: 'Conditions (JSON)',
      type: 'long-input',
      placeholder: '{"url": "contains", "value": "/checkout"}',
      condition: {
        field: 'operation',
        value: ['posthog_create_survey', 'posthog_update_survey'],
      },
    },
    {
      id: 'targetingFlagFilters',
      title: 'Targeting Flag Filters (JSON)',
      type: 'long-input',
      placeholder: '{"groups": [...]}',
      condition: {
        field: 'operation',
        value: ['posthog_create_survey', 'posthog_update_survey'],
      },
    },
    {
      id: 'linkedFlagId',
      title: 'Linked Feature Flag ID',
      type: 'short-input',
      placeholder: 'Feature flag ID',
      condition: {
        field: 'operation',
        value: ['posthog_create_survey', 'posthog_update_survey'],
      },
    },
    {
      id: 'responsesLimit',
      title: 'Responses Limit',
      type: 'short-input',
      placeholder: '1000',
      condition: {
        field: 'operation',
        value: ['posthog_create_survey', 'posthog_update_survey'],
      },
    },

    {
      id: 'limit',
      title: 'Limit',
      type: 'short-input',
      placeholder: '100',
      condition: {
        field: 'operation',
        value: [
          'posthog_list_persons',
          'posthog_list_insights',
          'posthog_list_dashboards',
          'posthog_list_actions',
          'posthog_list_cohorts',
          'posthog_list_annotations',
          'posthog_list_feature_flags',
          'posthog_list_experiments',
          'posthog_list_surveys',
          'posthog_list_session_recordings',
          'posthog_list_recording_playlists',
          'posthog_list_event_definitions',
          'posthog_list_property_definitions',
        ],
      },
    },
    {
      id: 'offset',
      title: 'Offset',
      type: 'short-input',
      placeholder: '0',
      condition: {
        field: 'operation',
        value: [
          'posthog_list_persons',
          'posthog_list_insights',
          'posthog_list_dashboards',
          'posthog_list_actions',
          'posthog_list_cohorts',
          'posthog_list_annotations',
          'posthog_list_feature_flags',
          'posthog_list_experiments',
          'posthog_list_surveys',
          'posthog_list_session_recordings',
          'posthog_list_recording_playlists',
          'posthog_list_event_definitions',
          'posthog_list_property_definitions',
        ],
      },
    },

    {
      id: 'search',
      title: 'Search',
      type: 'short-input',
      placeholder: 'Search query',
      condition: {
        field: 'operation',
        value: [
          'posthog_list_persons',
          'posthog_list_event_definitions',
          'posthog_list_property_definitions',
        ],
      },
    },

    {
      id: 'tags',
      title: 'Tags (comma-separated)',
      type: 'short-input',
      placeholder: 'tag1, tag2, tag3',
      condition: {
        field: 'operation',
        value: [
          'posthog_update_event_definition',
          'posthog_update_property_definition',
          'posthog_create_dashboard',
        ],
      },
    },

    {
      id: 'propertyType',
      title: 'Property Type',
      type: 'dropdown',
      options: [
        NO_CHANGE_OPTION,
        { label: 'DateTime', id: 'DateTime' },
        { label: 'String', id: 'String' },
        { label: 'Numeric', id: 'Numeric' },
        { label: 'Boolean', id: 'Boolean' },
      ],
      condition: { field: 'operation', value: 'posthog_update_property_definition' },
    },

    {
      id: 'organizationId',
      title: 'Organization ID',
      type: 'short-input',
      placeholder: 'Organization ID',
      condition: { field: 'operation', value: 'posthog_get_organization' },
      required: true,
    },
    {
      id: 'projectIdParam',
      title: 'Project ID',
      type: 'short-input',
      placeholder: 'Project ID',
      condition: { field: 'operation', value: 'posthog_get_project' },
      required: true,
    },
  ],

  tools: {
    access: [
      'posthog_capture_event',
      'posthog_batch_events',
      'posthog_list_persons',
      'posthog_get_person',
      'posthog_delete_person',
      'posthog_query',
      'posthog_list_insights',
      'posthog_get_insight',
      'posthog_create_insight',
      'posthog_update_insight',
      'posthog_list_dashboards',
      'posthog_get_dashboard',
      'posthog_create_dashboard',
      'posthog_list_actions',
      'posthog_list_cohorts',
      'posthog_get_cohort',
      'posthog_create_cohort',
      'posthog_update_cohort',
      'posthog_list_annotations',
      'posthog_create_annotation',
      'posthog_list_feature_flags',
      'posthog_get_feature_flag',
      'posthog_create_feature_flag',
      'posthog_update_feature_flag',
      'posthog_delete_feature_flag',
      'posthog_evaluate_flags',
      'posthog_list_experiments',
      'posthog_get_experiment',
      'posthog_create_experiment',
      'posthog_update_experiment',
      'posthog_list_surveys',
      'posthog_get_survey',
      'posthog_create_survey',
      'posthog_update_survey',
      'posthog_delete_survey',
      'posthog_list_session_recordings',
      'posthog_get_session_recording',
      'posthog_list_recording_playlists',
      'posthog_list_event_definitions',
      'posthog_get_event_definition',
      'posthog_update_event_definition',
      'posthog_list_property_definitions',
      'posthog_get_property_definition',
      'posthog_update_property_definition',
      'posthog_list_projects',
      'posthog_get_project',
      'posthog_list_organizations',
      'posthog_get_organization',
    ],
    config: {
      tool: (params) => {
        // Field renames in tool() are safe (they copy values, not coerce types)
        // and are needed for serialization-time validation of required fields
        if (params.operation === 'posthog_get_project' && params.projectIdParam) {
          params.projectId = params.projectIdParam
        }

        const flagOps = [
          'posthog_get_feature_flag',
          'posthog_update_feature_flag',
          'posthog_delete_feature_flag',
        ]
        if (flagOps.includes(params.operation as string) && params.featureFlagId) {
          params.flagId = params.featureFlagId
        }

        if (
          (params.operation === 'posthog_create_survey' ||
            params.operation === 'posthog_update_survey') &&
          params.surveyType
        ) {
          params.type = params.surveyType
        }

        if (params.operation === 'posthog_create_cohort' && params.isStatic !== undefined) {
          params.is_static = params.isStatic
        }

        if (params.operation === 'posthog_create_annotation' && params.dateMarker) {
          params.date_marker = params.dateMarker
        }

        if (params.operation === 'posthog_update_property_definition' && params.propertyType) {
          params.property_type = params.propertyType
        }

        if (
          (params.operation === 'posthog_create_insight' ||
            params.operation === 'posthog_update_insight') &&
          params.insightQuery
        ) {
          params.query = params.insightQuery
        }

        if (
          (params.operation === 'posthog_create_insight' ||
            params.operation === 'posthog_update_insight') &&
          params.insightTags
        ) {
          params.tags = params.insightTags
        }

        if (params.operation === 'posthog_list_persons' && params.distinctIdFilter) {
          params.distinctId = params.distinctIdFilter
        }

        if (
          params.operation === 'posthog_create_experiment' ||
          params.operation === 'posthog_update_experiment'
        ) {
          if (params.experimentStartDate) {
            params.startDate = params.experimentStartDate
          }
          if (params.experimentEndDate) {
            params.endDate = params.experimentEndDate
          }
        }

        if (
          params.operation === 'posthog_create_survey' ||
          params.operation === 'posthog_update_survey'
        ) {
          if (params.surveyStartDate) {
            params.startDate = params.surveyStartDate
          }
          if (params.surveyEndDate) {
            params.endDate = params.surveyEndDate
          }
        }

        return params.operation as string
      },
      params: (params, context) => {
        const result: Record<string, unknown> = {}
        if (params.limit) result.limit = Number(params.limit)
        if (params.offset) result.offset = Number(params.offset)
        if (
          params.rolloutPercentage &&
          mapperOperation(params, context) !== 'posthog_create_feature_flag'
        ) {
          result.rolloutPercentage = Number(params.rolloutPercentage)
        }
        if (params.responsesLimit) result.responsesLimit = Number(params.responsesLimit)
        // Assigned whenever present, so "Keep current" (`''`) replaces the raw input as unset.
        for (const key of SWITCH_PARAMS) {
          if (Object.hasOwn(params, key)) result[key] = toBooleanFromInput(params[key])
        }

        return result
      },
    },
  },

  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    region: { type: 'string', description: 'PostHog region (us or eu)' },
    host: { type: 'string', description: 'Self-hosted PostHog instance host' },
    projectApiKey: { type: 'string', description: 'Project API key for public endpoints' },
    apiKey: { type: 'string', description: 'Personal API key for private endpoints' },
    projectId: { type: 'string', description: 'PostHog project ID' },
    event: { type: 'string', description: 'Event name' },
    distinctId: { type: 'string', description: 'Unique user identifier' },
    properties: { type: 'string', description: 'Event properties as JSON' },
    timestamp: { type: 'string', description: 'Event timestamp (ISO 8601)' },
    batch: { type: 'string', description: 'Batch events as JSON array' },
    query: { type: 'string', description: 'HogQL query or JSON object' },
    values: { type: 'string', description: 'Query parameters' },
    personId: { type: 'string', description: 'Person ID' },
    insightId: { type: 'string', description: 'Insight ID' },
    dashboardId: { type: 'string', description: 'Dashboard ID' },
    cohortId: { type: 'string', description: 'Cohort ID' },
    featureFlagId: { type: 'string', description: 'Feature Flag ID' },
    experimentId: { type: 'string', description: 'Experiment ID' },
    surveyId: { type: 'string', description: 'Survey ID' },
    recordingId: { type: 'string', description: 'Recording ID' },
    eventDefinitionId: { type: 'string', description: 'Event Definition ID' },
    propertyDefinitionId: { type: 'string', description: 'Property Definition ID' },
    organizationId: { type: 'string', description: 'Organization ID' },
    projectIdParam: { type: 'string', description: 'Project ID parameter' },
    name: { type: 'string', description: 'Name' },
    description: { type: 'string', description: 'Description' },
    key: { type: 'string', description: 'Feature flag key' },
    filters: { type: 'string', description: 'Filters as JSON' },
    active: { type: 'boolean', description: 'Whether flag is active' },
    rolloutPercentage: { type: 'number', description: 'Rollout percentage (0-100)' },
    groups: { type: 'string', description: 'Cohort groups as JSON' },
    isStatic: { type: 'boolean', description: 'Whether the cohort is static' },
    deleted: { type: 'boolean', description: 'Whether to archive (soft-delete) the cohort' },
    content: { type: 'string', description: 'Annotation content' },
    dateMarker: { type: 'string', description: 'Annotation date' },
    scope: { type: 'string', description: 'Annotation scope' },
    featureFlagKey: { type: 'string', description: 'Feature flag key for experiment' },
    parameters: { type: 'string', description: 'Experiment parameters as JSON' },
    archived: { type: 'boolean', description: 'Whether to archive the experiment or survey' },
    questions: { type: 'string', description: 'Survey questions as JSON array' },
    surveyType: { type: 'string', description: 'Survey type (popover or api)' },
    insightQuery: { type: 'string', description: 'Insight query as JSON' },
    dashboards: { type: 'string', description: 'Comma-separated dashboard IDs' },
    insightTags: { type: 'string', description: 'Comma-separated insight tags' },
    favorited: { type: 'boolean', description: 'Whether the insight is favorited' },
    pinned: { type: 'boolean', description: 'Whether the dashboard is pinned' },
    useTemplate: { type: 'string', description: 'Dashboard template name to seed from' },
    limit: { type: 'number', description: 'Number of results to return' },
    offset: { type: 'number', description: 'Number of results to skip' },
    search: { type: 'string', description: 'Search query' },
    tags: { type: 'string', description: 'Tags (comma-separated)' },
    propertyType: { type: 'string', description: 'Property type' },
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the operation succeeded' },
    output: { type: 'json', description: 'Operation result data' },
    error: { type: 'string', description: 'Error message if operation failed' },
  },
}

export const PostHogBlockMeta = {
  tags: ['data-analytics', 'monitoring', 'feature-flags'],
  url: 'https://posthog.com',
  templates: [
    {
      icon: PosthogIcon,
      title: 'PostHog insight digest',
      prompt:
        'Create a scheduled daily workflow that pulls key PostHog insights — DAU, top events, funnels — and posts a digest to Slack with week-over-week deltas and emoji indicators.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['product', 'reporting'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: PosthogIcon,
      title: 'PostHog feature flag flip notifier',
      prompt:
        'Build a scheduled workflow that polls PostHog feature flags, detects status changes since the last run, and posts a Slack notification with the old and new state for each changed flag.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['engineering', 'monitoring'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: PosthogIcon,
      title: 'PostHog session replay triage',
      prompt:
        'Create a scheduled workflow that lists PostHog session recordings with rage clicks or dead clicks, scores each for severity, and creates a Linear ticket for the worst sessions.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['product', 'engineering'],
      alsoIntegrations: ['linear'],
    },
    {
      icon: PosthogIcon,
      title: 'PostHog event taxonomy enforcer',
      prompt:
        'Build a workflow that scans PostHog events daily, flags any new event names that violate the naming convention, and opens a Linear ticket for the engineer to clean up tracking debt.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['engineering', 'monitoring'],
      alsoIntegrations: ['linear'],
    },
    {
      icon: PosthogIcon,
      title: 'PostHog cohort enrichment',
      prompt:
        'Create a workflow that pulls a PostHog cohort, enriches each user with HubSpot lifecycle stage and Stripe LTV, and writes the enriched cohort to a tables-based targeting view.',
      modules: ['tables', 'agent', 'workflows'],
      category: 'marketing',
      tags: ['product', 'crm', 'sync'],
      alsoIntegrations: ['hubspot', 'stripe'],
    },
    {
      icon: PosthogIcon,
      title: 'PostHog + Profound user-journey enricher',
      prompt:
        'Build a scheduled weekly workflow that joins PostHog user journeys with Profound AI brand signal to identify how AI-driven discovery converts, and writes a report.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'marketing',
      tags: ['marketing', 'analysis'],
      alsoIntegrations: ['profound'],
    },
    {
      icon: PosthogIcon,
      title: 'PostHog survey response analyzer',
      prompt:
        'Create a scheduled workflow that lists active PostHog surveys, pulls their responses with a query, runs sentiment and theme analysis across the open-text answers, and posts a summary of top themes and NPS movement to Slack.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['product', 'analysis', 'reporting'],
      alsoIntegrations: ['slack'],
    },
  ],
  skills: [
    {
      name: 'capture-event',
      description: 'Send a product analytics event to PostHog for a user with custom properties.',
      content:
        '# Capture Event\n\nRecord a user action in PostHog.\n\n## Steps\n1. Use the Capture Event operation with the Project API Key and Project ID.\n2. Set the Event Name (for example purchase_completed) and the Distinct ID identifying the user.\n3. Add Properties as a JSON object with relevant context such as plan, price, or page, and optionally a Timestamp.\n4. For many events at once, use Batch Events with a JSON array instead.\n\n## Output\nConfirm the event name and user it was captured for, and report success or any validation error returned.',
    },
    {
      name: 'query-product-data',
      description: 'Run a HogQL query against PostHog to answer a product analytics question.',
      content:
        '# Query Product Data\n\nPull custom analytics with HogQL.\n\n## Steps\n1. Use the Run Query operation with your Personal API Key, Project ID, and Region.\n2. Write the HogQL Query (SQL-like) to compute the metric, for example daily active users or top events over a window.\n3. Pass Query Values for any parameters.\n4. Aggregate or format the returned rows for the answer.\n\n## Output\nThe query result rows summarized into a direct answer, noting the time window and any assumptions in the query.',
    },
    {
      name: 'manage-feature-flag',
      description: 'Create, update, or toggle a PostHog feature flag and control its rollout.',
      content:
        '# Manage Feature Flag\n\nControl a feature rollout in PostHog.\n\n## Steps\n1. Use Create Feature Flag with a Flag Key, Name, and a Rollout Percentage, or Update Feature Flag by Feature Flag ID to change state.\n2. Set Active on or off and supply Filters as JSON to target specific cohorts or person properties.\n3. Provide the Personal API Key, Project ID, and Region.\n4. Use List Feature Flags to confirm the current state.\n\n## Output\nReport the flag key, whether it is active, and the rollout percentage or targeting now in effect.',
    },
    {
      name: 'analyze-survey-responses',
      description: 'List PostHog surveys and pull responses to summarize themes and satisfaction.',
      content:
        '# Analyze Survey Responses\n\nTurn survey feedback into insight.\n\n## Steps\n1. Use List Surveys to find the active survey, then Get Survey for its definition.\n2. Use Run Query (HogQL) to pull the survey response events for that survey over a date window.\n3. Group open-text answers by theme and compute the rating or NPS distribution.\n\n## Output\nA short summary of the top themes from open responses plus the rating or NPS breakdown and any notable movement.',
    },
    {
      name: 'add-release-annotation',
      description:
        'Create a PostHog annotation marking a deploy or release on the analytics timeline.',
      content:
        '# Add Release Annotation\n\nMark an event on the PostHog timeline for context.\n\n## Steps\n1. Use the Create Annotation operation with the Personal API Key, Project ID, and Region.\n2. Provide the Content describing what happened (for example a deploy or campaign launch) and a Date Marker timestamp.\n3. Set the Scope to project or dashboard item.\n\n## Output\nConfirm the annotation content and the date it was placed on so charts show the marker.',
    },
  ],
} as const satisfies BlockMeta
