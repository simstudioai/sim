import integrationNavigation from 'docs/content/integration-navigation.json'
import type { NextConfig } from 'next'

/** The shape Next expects back from `next.config.ts`'s `redirects()`. */
type DocsRedirect = Awaited<ReturnType<NonNullable<NextConfig['redirects']>>>[number]

/**
 * Every unprefixed path redirect, in match order — Next applies the first
 * matching rule.
 *
 * The whole table lives here rather than only the `/api-reference/` block: Next
 * applies the first matching rule, so splitting one ordered list across two
 * modules would make match order an emergent property of two files.
 */
const PATH_REDIRECTS: DocsRedirect[] = [
  // The academy was removed; each lesson redirects to the reference page covering its topic.
  { source: '/academy', destination: '/introduction', permanent: true },
  { source: '/academy/agents/intro', destination: '/agents', permanent: true },
  { source: '/academy/agents/block', destination: '/workflows/blocks/agent', permanent: true },
  { source: '/academy/agents/memory', destination: '/workflows/blocks/agent', permanent: true },
  { source: '/academy/agents/skills', destination: '/agents/skills', permanent: true },
  {
    source: '/academy/agents/tool-calling',
    destination: '/workflows/blocks/agent',
    permanent: true,
  },
  { source: '/academy/chat/intro', destination: '/chat', permanent: true },
  { source: '/academy/chat/building', destination: '/chat/workflows', permanent: true },
  { source: '/academy/files/intro', destination: '/files', permanent: true },
  { source: '/academy/files/object', destination: '/files/passing-files', permanent: true },
  { source: '/academy/knowledge-bases/intro', destination: '/knowledgebase', permanent: true },
  {
    source: '/academy/knowledge-bases/connectors',
    destination: '/knowledgebase/connectors',
    permanent: true,
  },
  { source: '/academy/tables/intro', destination: '/tables', permanent: true },
  {
    source: '/academy/tables/operations',
    destination: '/tables/using-in-workflows',
    permanent: true,
  },
  {
    source: '/academy/tables/workflow-columns',
    destination: '/tables/workflow-columns',
    permanent: true,
  },
  { source: '/academy/workflows/intro', destination: '/workflows', permanent: true },
  {
    source: '/academy/workflows/branching',
    destination: '/workflows/blocks/condition',
    permanent: true,
  },
  { source: '/academy/workflows/loops', destination: '/workflows/blocks/loop', permanent: true },
  {
    source: '/academy/workflows/subworkflows',
    destination: '/workflows/blocks/workflow',
    permanent: true,
  },
  {
    source: '/academy/workflows/deployment',
    destination: '/workflows/deployment',
    permanent: true,
  },
  { source: '/academy/workflows/logs', destination: '/logs-debugging', permanent: true },
  {
    source: '/academy/use-cases/document-extraction',
    destination: '/files/using-in-workflows',
    permanent: true,
  },
  {
    source: '/academy/use-cases/monitoring-research',
    destination: '/workflows/triggers/schedule',
    permanent: true,
  },
  {
    source: '/academy/use-cases/sales-data-enrichment',
    destination: '/tables/workflow-columns',
    permanent: true,
  },
  { source: '/academy/use-cases/slack-it-triage', destination: '/chat', permanent: true },
  { source: '/academy/:path*', destination: '/introduction', permanent: true },
  ...Object.entries(integrationNavigation.redirects).map(([from, to]) => ({
    source: `/integrations/${from}`,
    destination: `/integrations/${to}`,
    permanent: true,
  })),
  {
    source: '/',
    destination: '/introduction',
    permanent: true,
  },
  { source: '/api-reference', destination: '/api-reference/getting-started', permanent: true },
  // sdks/* folded into api-reference/
  { source: '/sdks', destination: '/api-reference/getting-started', permanent: true },
  { source: '/sdks/typescript', destination: '/api-reference/getting-started', permanent: true },
  { source: '/sdks/python', destination: '/api-reference/getting-started', permanent: true },
  // TypeScript and Python SDKs removed; their pages point at the HTTP API quickstart
  {
    source: '/api-reference/typescript',
    destination: '/api-reference/getting-started',
    permanent: true,
  },
  {
    source: '/api-reference/python',
    destination: '/api-reference/getting-started',
    permanent: true,
  },
  // building-agents/agents merged into the building-agents overview
  { source: '/building-agents/agents', destination: '/agents', permanent: true },
  // form deployment removed
  { source: '/deployment/form', destination: '/workflows/deployment', permanent: true },
  // workspace as code moved into the workflows-as-code section
  {
    source: '/workflows/workspace-code',
    destination: '/workflows/code/workspace',
    permanent: true,
  },
  // copilot deprecated and removed
  { source: '/copilot', destination: '/chat', permanent: true },
  { source: '/copilot/:path*', destination: '/chat', permanent: true },
  // white-labeling removed
  {
    source: '/platform/enterprise/whitelabeling',
    destination: '/platform/enterprise',
    permanent: true,
  },
  // the cloud-platforms page merged into reference architectures
  {
    source: '/platform/self-hosting/platforms',
    destination: '/platform/self-hosting/reference-architectures',
    permanent: true,
  },
  // self-hosting pages merged into the guide that now covers each topic
  {
    source: '/platform/self-hosting/architecture',
    destination: '/platform/self-hosting',
    permanent: true,
  },
  {
    source: '/platform/self-hosting/verify',
    destination: '/platform/self-hosting/production',
    permanent: true,
  },
  {
    source: '/platform/self-hosting/:slug(redis|object-storage)',
    destination: '/platform/self-hosting/storage',
    permanent: true,
  },
  {
    source: '/platform/self-hosting/email',
    destination: '/platform/self-hosting/authentication',
    permanent: true,
  },
  {
    source: '/platform/self-hosting/local-models',
    destination: '/platform/self-hosting/chat',
    permanent: true,
  },
  {
    source: '/platform/self-hosting/search',
    destination: '/platform/self-hosting/integrations-oauth',
    permanent: true,
  },
  {
    source: '/platform/self-hosting/:slug(background-jobs|observability)',
    destination: '/platform/self-hosting/scaling',
    permanent: true,
  },
  // mothership/* renamed to chat/* — the surface is "Chat", the agent is "Sim"
  { source: '/mothership', destination: '/chat', permanent: true },
  { source: '/mothership/:path*', destination: '/chat/:path*', permanent: true },
  // connections/* and variables/* collapsed into single pages under workflows/
  { source: '/connections', destination: '/workflows/connections', permanent: true },
  { source: '/connections/:path*', destination: '/workflows/connections', permanent: true },
  { source: '/variables', destination: '/workflows/variables', permanent: true },
  { source: '/variables/:path*', destination: '/workflows/variables', permanent: true },
  // capabilities/* renamed to building-agents/*
  { source: '/capabilities', destination: '/agents', permanent: true },
  { source: '/capabilities/agents', destination: '/agents', permanent: true },
  {
    source: '/capabilities/choosing',
    destination: '/agents/choosing',
    permanent: true,
  },
  // execution/* was broken up; redirect old URLs to their new homes
  { source: '/execution', destination: '/workflows', permanent: true },
  { source: '/execution/index', destination: '/workflows', permanent: true },
  { source: '/execution/basics', destination: '/workflows/how-it-runs', permanent: true },
  { source: '/execution/files', destination: '/files/passing-files', permanent: true },
  { source: '/execution/logging', destination: '/logs-debugging/logging', permanent: true },
  { source: '/execution/costs', destination: '/platform/costs', permanent: true },
  { source: '/execution/api', destination: '/api-reference/getting-started', permanent: true },
  {
    source: '/execution/api-deployment',
    destination: '/workflows/deployment/api',
    permanent: true,
  },
  { source: '/execution/chat', destination: '/workflows/deployment/chat', permanent: true },
  // Points at the final page, not at `/deployment/form` — that is itself a
  // redirect source above, and Next does not chain rules internally.
  { source: '/execution/form', destination: '/workflows/deployment', permanent: true },
  {
    source: '/mcp/deploy-workflows',
    destination: '/workflows/deployment/mcp',
    permanent: true,
  },
  { source: '/building-agents', destination: '/agents', permanent: true },
  { source: '/building-agents/:path*', destination: '/agents/:path*', permanent: true },
  // Browsers may retain this permanent redirect; the workspace guide uses /mcp/overview.
  { source: '/mcp', destination: '/agents/mcp', permanent: true },
  { source: '/skills', destination: '/agents/skills', permanent: true },
  // tools/ + triggers/<service> unified into per-service integrations/ pages.
  // Specific moves first (Next applies the first matching redirect):
  {
    source: '/tools/custom-tools',
    destination: '/agents/custom-tools',
    permanent: true,
  },
  // evernote integration page removed; without this the /tools/:slug rule below
  // would permanently redirect /tools/evernote into a 404.
  { source: '/tools/evernote', destination: '/integrations', permanent: true },
  { source: '/integrations/evernote', destination: '/integrations', permanent: true },
  { source: '/tools', destination: '/integrations', permanent: true },
  { source: '/tools/:slug', destination: '/integrations/:slug', permanent: true },
  // Old blocks/triggers index pages were folded into the workflows overview.
  // Native trigger pages (/triggers/start|schedule|webhook|rss|table) still exist.
  { source: '/blocks', destination: '/workflows#blocks', permanent: true },
  { source: '/triggers', destination: '/workflows#triggers', permanent: true },
  // Integration trigger pages: provider slug differs from the block type for a few.
  {
    source: '/triggers/jsm',
    destination: '/integrations/jira_service_management',
    permanent: true,
  },
  {
    source: '/triggers/google-calendar',
    destination: '/integrations/google_calendar',
    permanent: true,
  },
  {
    source: '/triggers/google-drive',
    destination: '/integrations/google_drive',
    permanent: true,
  },
  {
    source: '/triggers/google-sheets',
    destination: '/integrations/google_sheets',
    permanent: true,
  },
  {
    source: '/triggers/microsoft-teams',
    destination: '/integrations/microsoft_teams',
    permanent: true,
  },
  {
    source:
      '/triggers/:slug(airtable|ashby|attio|azure_devops|calcom|calendly|circleback|confluence|emailbison|fathom|fireflies|github|gmail|gong|google_forms|grain|greenhouse|hubspot|imap|intercom|jira|lemlist|linear|monday|notion|outlook|resend|salesforce|sendblue|servicenow|slack|stripe|telegram|twilio_voice|typeform|vercel|webflow|whatsapp|zoom)',
    destination: '/integrations/:slug',
    permanent: true,
  },
  // URL structure now mirrors the sidebar: sections own their pages.
  { source: '/blocks/:slug', destination: '/workflows/blocks/:slug', permanent: true },
  {
    source: '/triggers/:slug(start|schedule|webhook|rss|table|sim)',
    destination: '/workflows/triggers/:slug',
    permanent: true,
  },
  // the API trigger merged into the Start block; calling a workflow is documented under API deployment
  { source: '/triggers/api', destination: '/workflows/deployment/api', permanent: true },
  { source: '/deployment', destination: '/workflows/deployment', permanent: true },
  {
    source: '/deployment/:path*',
    destination: '/workflows/deployment/:path*',
    permanent: true,
  },
  { source: '/mailer', destination: '/chat/mailer', permanent: true },
  { source: '/credentials', destination: '/platform/credentials', permanent: true },
  {
    source: '/credentials/:path*',
    destination: '/platform/credentials',
    permanent: true,
  },
  { source: '/permissions', destination: '/platform/permissions', permanent: true },
  {
    source: '/permissions/:path*',
    destination: '/platform/permissions',
    permanent: true,
  },
  { source: '/workspaces/fundamentals', destination: '/platform/workspaces', permanent: true },
  {
    source: '/workspaces/:slug(organization|permissions|credentials)',
    destination: '/platform/:slug',
    permanent: true,
  },
  { source: '/costs', destination: '/platform/costs', permanent: true },
  { source: '/self-hosting', destination: '/platform/self-hosting', permanent: true },
  {
    source: '/self-hosting/:path*',
    destination: '/platform/self-hosting/:path*',
    permanent: true,
  },
  { source: '/enterprise', destination: '/platform/enterprise', permanent: true },
  {
    source: '/enterprise/:path*',
    destination: '/platform/enterprise/:path*',
    permanent: true,
  },

  /**
   * Continuity for the `/api-reference/` operation pages retired when the docs
   * moved from the single v1 `openapi.json` to the seven code-first v2 specs.
   *
   * Every source below was a live, sitemap-submitted page whose slug no longer
   * exists in the generated set. `scripts/openapi/docs-redirects.test.ts`
   * documents and implements the slug derivation.
   *
   * `permanent: true` (308) is reserved for a true 1:1 successor: same operation,
   * renamed. A 308 is cached indefinitely and is effectively unrecallable, so
   * anything that collapses two pages into one, changes the identifier model, or
   * lands on a merely adjacent operation uses `permanent: false` (307).
   *
   * `scripts/openapi/docs-redirects.test.ts` pins both halves of the invariant
   * against the specs: no source may shadow a live slug, and every destination
   * must resolve.
   */
  // Pure operationId renames — same path and method, v1 -> v2.
  {
    // `/rows/find` became `/rows/search`: same operation, renamed once the
    // surface settled on `query` for a structured predicate and `search` for
    // text.
    source: '/api-reference/tables/findTableRows',
    destination: '/api-reference/tables/searchTableRows',
    permanent: true,
  },
  {
    // `/columns/run` became `POST /tables/{tableId}/dispatches`: it always
    // created a dispatch and was polled as one, and `GET .../dispatches`
    // already sat at the path it now posts to.
    //
    // These two are the only operations that pass retired a *published* slug —
    // confirmed by diffing operationIds in the committed specs, not by reading
    // the diff, because a path can move while its operationId (and therefore
    // its docs slug) stays put, and an operationId can change without the path
    // moving. Everything else renamed alongside them was added and removed
    // within the same unreleased branch.
    source: '/api-reference/tables/runTableColumns',
    destination: '/api-reference/tables/createTableDispatch',
    permanent: true,
  },
  {
    source: '/api-reference/audit-logs/getAuditLogDetails',
    destination: '/api-reference/audit-logs/getAuditLog',
    permanent: true,
  },
  {
    source: '/api-reference/knowledge-bases/listDocuments',
    destination: '/api-reference/knowledge-bases/listKnowledgeDocuments',
    permanent: true,
  },
  {
    source: '/api-reference/knowledge-bases/getDocument',
    destination: '/api-reference/knowledge-bases/getKnowledgeDocument',
    permanent: true,
  },
  {
    source: '/api-reference/knowledge-bases/deleteDocument',
    destination: '/api-reference/knowledge-bases/deleteKnowledgeDocument',
    permanent: true,
  },
  {
    source: '/api-reference/knowledge-bases/uploadDocument',
    destination: '/api-reference/knowledge-bases/uploadKnowledgeDocument',
    permanent: true,
  },
  {
    source: '/api-reference/knowledge-bases/searchKnowledgeBase',
    destination: '/api-reference/knowledge-bases/searchKnowledge',
    permanent: true,
  },
  {
    source: '/api-reference/logs/queryLogs',
    destination: '/api-reference/logs/listLogs',
    permanent: true,
  },
  {
    source: '/api-reference/tables/listRows',
    destination: '/api-reference/tables/listTableRows',
    permanent: true,
  },
  {
    source: '/api-reference/tables/getRow',
    destination: '/api-reference/tables/getTableRow',
    permanent: true,
  },
  {
    source: '/api-reference/tables/insertRows',
    destination: '/api-reference/tables/createTableRows',
    permanent: true,
  },
  {
    source: '/api-reference/tables/updateRow',
    destination: '/api-reference/tables/updateTableRow',
    permanent: true,
  },
  // v1 `PUT /rows` and v2 `PATCH /rows` are both the filter-predicate bulk update.
  {
    source: '/api-reference/tables/updateRows',
    destination: '/api-reference/tables/updateTableRows',
    permanent: true,
  },
  {
    source: '/api-reference/tables/deleteRow',
    destination: '/api-reference/tables/deleteTableRow',
    permanent: true,
  },
  {
    source: '/api-reference/tables/deleteRows',
    destination: '/api-reference/tables/deleteTableRows',
    permanent: true,
  },
  {
    source: '/api-reference/tables/upsertRow',
    destination: '/api-reference/tables/upsertTableRow',
    permanent: true,
  },
  {
    source: '/api-reference/tables/addColumn',
    destination: '/api-reference/tables/addTableColumn',
    permanent: true,
  },
  {
    source: '/api-reference/tables/updateColumn',
    destination: '/api-reference/tables/updateTableColumn',
    permanent: true,
  },
  {
    source: '/api-reference/tables/deleteColumn',
    destination: '/api-reference/tables/deleteTableColumn',
    permanent: true,
  },
  {
    source: '/api-reference/workflows/executeWorkflow',
    destination: '/api-reference/workflows/executeWorkflowV2',
    permanent: true,
  },
  {
    source: '/api-reference/workflows/getWorkflowExecution',
    destination: '/api-reference/workflow-runs/getWorkflowRunV2',
    permanent: true,
  },
  {
    source: '/api-reference/workflows/cancelExecution',
    destination: '/api-reference/workflow-runs/cancelRunV2',
    permanent: true,
  },
  // Approximations — 307 so a better destination stays reachable later.
  // v1 took multipart up to 100MB; v2 `createFile` takes inline UTF-8/base64
  // and defers larger payloads to an upload session.
  {
    source: '/api-reference/files/uploadFile',
    destination: '/api-reference/files/createFile',
    permanent: false,
  },
  // The human-in-the-loop tag is retired: pause state is now a field on the
  // run resource rather than its own endpoint family.
  {
    source: '/api-reference/human-in-the-loop/listPausedExecutions',
    destination: '/api-reference/workflow-runs/listWorkflowRunsV2',
    permanent: false,
  },
  {
    source: '/api-reference/human-in-the-loop/getPausedExecution',
    destination: '/api-reference/workflow-runs/getWorkflowRunV2',
    permanent: false,
  },
  {
    source: '/api-reference/human-in-the-loop/getPausedExecutionByResumePath',
    destination: '/api-reference/workflow-runs/getWorkflowRunV2',
    permanent: false,
  },
  {
    source: '/api-reference/human-in-the-loop/getPauseContext',
    destination: '/api-reference/workflow-runs/getWorkflowRunV2',
    permanent: false,
  },
  {
    source: '/api-reference/human-in-the-loop/resumeExecution',
    destination: '/api-reference/workflow-runs/resumeWorkflowRunV2',
    permanent: false,
  },
  // Two v1 identifiers (log id, execution id) collapse onto one v2 runId.
  {
    source: '/api-reference/logs/getLogDetails',
    destination: '/api-reference/logs/getLog',
    permanent: false,
  },
  {
    source: '/api-reference/logs/getExecutionDetails',
    destination: '/api-reference/logs/getLog',
    permanent: false,
  },
  // v1 updated a batch of rows by id; v2 has no by-id batch, only the predicate form.
  {
    source: '/api-reference/tables/batchUpdateRows',
    destination: '/api-reference/tables/updateTableRows',
    permanent: false,
  },
  // v1 reported rate limits alongside spend and storage; v2 billing status
  // carries plan, credit allowance, and storage quota but not rate limits.
  {
    source: '/api-reference/usage/getUsageLimits',
    destination: '/api-reference/billing/getBillingStatus',
    permanent: false,
  },
  // v1 polled a jobId; the v2 queue receipt returns a `statusUrl` pointing at
  // this run endpoint, which is the successor poll target.
  {
    source: '/api-reference/workflows/getJobStatus',
    destination: '/api-reference/workflow-runs/getWorkflowRunV2',
    permanent: false,
  },

  /**
   * Model comparisons dropped when one of their models was retired
   * (`MODEL_COMPARISON_PAIRS` refuses retired models). A pair whose model the
   * provider now routes to a named successor lands on the same comparison with
   * that successor; any other lands on the retired model's own page, which stays
   * published and names the model it runs on now. Neither is the same page, so
   * both are 307s.
   */
  {
    source: '/models/compare/claude-opus-5-5-vs-gemini-4-argon',
    destination: '/models/compare/claude-opus-5-6-vs-gemini-4-carbon',
    permanent: false,
  },
  {
    source: '/models/compare/claude-sonnet-5-5-vs-gemini-4-argon',
    destination: '/models/compare/claude-sonnet-5-6-vs-gemini-4-carbon',
    permanent: false,
  },
  {
    source: '/models/compare/gemini-4-argon-vs-deepseek-v4-pro',
    destination: '/models/compare/gemini-4-carbon-vs-deepseek-v4-pro',
    permanent: false,
  },
  {
    source: '/models/compare/gemini-4-argon-vs-gemini-3-8-flash',
    destination: '/models/compare/gemini-4-carbon-vs-gemini-3-8-flash',
    permanent: false,
  },
  {
    source: '/models/compare/gemini-4-argon-vs-grok-4-7',
    destination: '/models/compare/gemini-4-carbon-vs-grok-4-7',
    permanent: false,
  },
  {
    source: '/models/compare/gpt-6-astra-vs-gemini-4-argon',
    destination: '/models/compare/gpt-6-astra-vs-gemini-4-carbon',
    permanent: false,
  },
  {
    source: '/models/compare/gpt-6-sol-vs-gemini-4-argon',
    destination: '/models/compare/gpt-6-sol-vs-gemini-4-carbon',
    permanent: false,
  },
  {
    source: '/models/compare/gpt-5-vs-gpt-5-mini',
    destination: '/models/openai/gpt-5',
    permanent: false,
  },
  {
    source: '/models/compare/gpt-5-vs-gpt-4-1',
    destination: '/models/openai/gpt-5',
    permanent: false,
  },
  {
    source: '/models/compare/gpt-5-vs-claude-sonnet-4-6',
    destination: '/models/openai/gpt-5',
    permanent: false,
  },
  {
    source: '/models/compare/gpt-5-vs-gemini-2-5-pro',
    destination: '/models/openai/gpt-5',
    permanent: false,
  },
  {
    source: '/models/compare/gpt-5-mini-vs-gemini-2-5-flash',
    destination: '/models/openai/gpt-5-mini',
    permanent: false,
  },
  {
    source: '/models/compare/gemini-3-1-pro-preview-vs-gemini-2-5-pro',
    destination: '/models/google/gemini-2-5-pro',
    permanent: false,
  },
  {
    source: '/models/compare/gemini-2-5-pro-vs-gemini-2-5-flash',
    destination: '/models/google/gemini-2-5-pro',
    permanent: false,
  },
  {
    source: '/models/compare/gemini-2-5-flash-vs-gemini-2-5-flash-lite',
    destination: '/models/google/gemini-2-5-flash',
    permanent: false,
  },

  /**
   * Model comparisons moved to the newer model when Claude Opus 5.6 and Claude
   * Sonnet 5.6 replaced Opus 5.5 and Sonnet 5.5 in the curated pairs. The older
   * model is still callable, so each lands on the same matchup with its successor:
   * a different page, so a 307.
   */
  {
    source: '/models/compare/claude-opus-5-5-vs-claude-sonnet-5-5',
    destination: '/models/compare/claude-opus-5-6-vs-claude-sonnet-5-6',
    permanent: false,
  },
  {
    source: '/models/compare/claude-sonnet-5-5-vs-claude-haiku-5-5',
    destination: '/models/compare/claude-sonnet-5-6-vs-claude-haiku-5-5',
    permanent: false,
  },
  {
    source: '/models/compare/claude-opus-5-5-vs-claude-haiku-5-5',
    destination: '/models/compare/claude-opus-5-6-vs-claude-haiku-5-5',
    permanent: false,
  },
  {
    source: '/models/compare/claude-fable-5-1-vs-claude-opus-5-5',
    destination: '/models/compare/claude-fable-5-1-vs-claude-opus-5-6',
    permanent: false,
  },
  {
    source: '/models/compare/claude-opus-5-5-vs-claude-opus-4-8',
    destination: '/models/compare/claude-opus-5-6-vs-claude-opus-4-8',
    permanent: false,
  },
  {
    source: '/models/compare/claude-sonnet-5-5-vs-claude-sonnet-4-6',
    destination: '/models/compare/claude-sonnet-5-6-vs-claude-sonnet-4-6',
    permanent: false,
  },
  {
    source: '/models/compare/claude-opus-5-5-vs-gpt-6-astra',
    destination: '/models/compare/claude-opus-5-6-vs-gpt-6-astra',
    permanent: false,
  },
  {
    source: '/models/compare/claude-opus-5-5-vs-gemini-4-carbon',
    destination: '/models/compare/claude-opus-5-6-vs-gemini-4-carbon',
    permanent: false,
  },
  {
    source: '/models/compare/claude-sonnet-5-5-vs-gpt-6-sol',
    destination: '/models/compare/claude-sonnet-5-6-vs-gpt-6-sol',
    permanent: false,
  },
  {
    source: '/models/compare/claude-sonnet-5-5-vs-gemini-4-carbon',
    destination: '/models/compare/claude-sonnet-5-6-vs-gemini-4-carbon',
    permanent: false,
  },
  {
    source: '/models/compare/claude-opus-5-5-vs-grok-4-7',
    destination: '/models/compare/claude-opus-5-6-vs-grok-4-7',
    permanent: false,
  },
  {
    source: '/models/compare/claude-opus-5-5-vs-deepseek-v4-pro',
    destination: '/models/compare/claude-opus-5-6-vs-deepseek-v4-pro',
    permanent: false,
  },
  {
    source: '/models/compare/claude-sonnet-5-5-vs-kimi-k3',
    destination: '/models/compare/claude-sonnet-5-6-vs-kimi-k3',
    permanent: false,
  },
  {
    source: '/models/compare/claude-sonnet-5-5-vs-glm-5-3',
    destination: '/models/compare/claude-sonnet-5-6-vs-glm-5-3',
    permanent: false,
  },
  {
    source: '/models/compare/claude-opus-5-5-vs-mistral-large-4',
    destination: '/models/compare/claude-opus-5-6-vs-mistral-large-4',
    permanent: false,
  },
]

/**
 * Locale prefixes the docs served before translations were removed in #7247
 * (`lib/i18n.ts` declared `en`, `es`, `fr`, `de`, `ja`, `zh`; `en` was hidden).
 * Search engines still hold these URLs, so each one 308s to its English page.
 */
const RETIRED_LOCALE_PREFIX = '/:lang(en|es|fr|de|ja|zh)'

/**
 * Every redirect the docs site serves, in match order — Next applies the first
 * matching rule and does not chain them internally.
 *
 * Each path redirect is repeated under the retired locale prefix with the same
 * destination, so `/fr/tools/x` lands on `/integrations/x` in one hop rather
 * than stripping the locale and redirecting again. The trailing catch-all
 * strips the prefix from every other path, which already resolves.
 */
export const DOCS_REDIRECTS: DocsRedirect[] = [
  ...PATH_REDIRECTS,
  ...PATH_REDIRECTS.map((rule) => ({
    ...rule,
    source: rule.source === '/' ? RETIRED_LOCALE_PREFIX : `${RETIRED_LOCALE_PREFIX}${rule.source}`,
  })),
  { source: `${RETIRED_LOCALE_PREFIX}/:path*`, destination: '/:path*', permanent: true },
]
