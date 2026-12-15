import type { ServerSelectorKey } from '@/lib/selectors/manifest'
import { internalSelectorAttachments } from '@/lib/selectors/server/internal'
import { airtableSelectorAttachments } from '@/lib/selectors/server/providers/airtable'
import { asanaSelectorAttachments } from '@/lib/selectors/server/providers/asana'
import { attioSelectorAttachments } from '@/lib/selectors/server/providers/attio'
import { autodeskSelectorAttachments } from '@/lib/selectors/server/providers/autodesk'
import { autodeskFormaSelectorAttachments } from '@/lib/selectors/server/providers/autodesk-forma'
import { bigQuerySelectorAttachments } from '@/lib/selectors/server/providers/bigquery'
import { bitbucketSelectorAttachments } from '@/lib/selectors/server/providers/bitbucket'
import { calcomSelectorAttachments } from '@/lib/selectors/server/providers/calcom'
import { clickupSelectorAttachments } from '@/lib/selectors/server/providers/clickup'
import { cloudWatchSelectorAttachments } from '@/lib/selectors/server/providers/cloudwatch'
import { codaSelectorAttachments } from '@/lib/selectors/server/providers/coda'
import { confluenceSelectorAttachments } from '@/lib/selectors/server/providers/confluence'
import { fivetranSelectorAttachments } from '@/lib/selectors/server/providers/fivetran'
import { flowSelectorAttachments } from '@/lib/selectors/server/providers/flow'
import { gaugeSelectorAttachments } from '@/lib/selectors/server/providers/gauge'
import { githubSelectorAttachments } from '@/lib/selectors/server/providers/github'
import { googleSelectorAttachments } from '@/lib/selectors/server/providers/google'
import { harmonicSelectorAttachments } from '@/lib/selectors/server/providers/harmonic'
import { helpScoutSelectorAttachments } from '@/lib/selectors/server/providers/helpscout'
import { hubspotSelectorAttachments } from '@/lib/selectors/server/providers/hubspot'
import { imapSelectorAttachments } from '@/lib/selectors/server/providers/imap'
import { jamaSelectorAttachments } from '@/lib/selectors/server/providers/jama'
import { jiraSelectorAttachments } from '@/lib/selectors/server/providers/jira'
import { jsmSelectorAttachments } from '@/lib/selectors/server/providers/jsm'
import { linearSelectorAttachments } from '@/lib/selectors/server/providers/linear'
import { managedAgentSelectorAttachments } from '@/lib/selectors/server/providers/managed-agent'
import { mcpSelectorAttachments } from '@/lib/selectors/server/providers/mcp'
import { microsoftSelectorAttachments } from '@/lib/selectors/server/providers/microsoft'
import { mondaySelectorAttachments } from '@/lib/selectors/server/providers/monday'
import { netsuiteSelectorAttachments } from '@/lib/selectors/server/providers/netsuite'
import { notionSelectorAttachments } from '@/lib/selectors/server/providers/notion'
import { palantirFoundrySelectorAttachments } from '@/lib/selectors/server/providers/palantir-foundry'
import { pipedriveSelectorAttachments } from '@/lib/selectors/server/providers/pipedrive'
import { planetScaleSelectorAttachments } from '@/lib/selectors/server/providers/planetscale'
import { powerBISelectorAttachments } from '@/lib/selectors/server/providers/powerbi'
import { qualysSelectorAttachments } from '@/lib/selectors/server/providers/qualys'
import { sharepointSelectorAttachments } from '@/lib/selectors/server/providers/sharepoint'
import { slackSelectorAttachments } from '@/lib/selectors/server/providers/slack'
import { snowflakeSelectorAttachments } from '@/lib/selectors/server/providers/snowflake'
import { trelloSelectorAttachments } from '@/lib/selectors/server/providers/trello'
import { wealthboxSelectorAttachments } from '@/lib/selectors/server/providers/wealthbox'
import { webflowSelectorAttachments } from '@/lib/selectors/server/providers/webflow'
import { zohoDeskSelectorAttachments } from '@/lib/selectors/server/providers/zoho-desk'
import { zoomSelectorAttachments } from '@/lib/selectors/server/providers/zoom'
import type { ServerSelectorAttachment } from '@/lib/selectors/server/types'

export const serverSelectorRegistry = {
  ...flowSelectorAttachments,
  ...jamaSelectorAttachments,
  ...internalSelectorAttachments,
  ...mcpSelectorAttachments,
  ...airtableSelectorAttachments,
  ...asanaSelectorAttachments,
  ...attioSelectorAttachments,
  ...autodeskSelectorAttachments,
  ...autodeskFormaSelectorAttachments,
  ...bigQuerySelectorAttachments,
  ...bitbucketSelectorAttachments,
  ...calcomSelectorAttachments,
  ...clickupSelectorAttachments,
  ...cloudWatchSelectorAttachments,
  ...codaSelectorAttachments,
  ...confluenceSelectorAttachments,
  ...fivetranSelectorAttachments,
  ...gaugeSelectorAttachments,
  ...googleSelectorAttachments,
  ...githubSelectorAttachments,
  ...harmonicSelectorAttachments,
  ...helpScoutSelectorAttachments,
  ...hubspotSelectorAttachments,
  ...imapSelectorAttachments,
  ...jiraSelectorAttachments,
  ...jsmSelectorAttachments,
  ...linearSelectorAttachments,
  ...managedAgentSelectorAttachments,
  ...microsoftSelectorAttachments,
  ...mondaySelectorAttachments,
  ...netsuiteSelectorAttachments,
  ...palantirFoundrySelectorAttachments,
  ...qualysSelectorAttachments,
  ...notionSelectorAttachments,
  ...pipedriveSelectorAttachments,
  ...planetScaleSelectorAttachments,
  ...powerBISelectorAttachments,
  ...sharepointSelectorAttachments,
  ...slackSelectorAttachments,
  ...snowflakeSelectorAttachments,
  ...trelloSelectorAttachments,
  ...wealthboxSelectorAttachments,
  ...webflowSelectorAttachments,
  ...zohoDeskSelectorAttachments,
  ...zoomSelectorAttachments,
} satisfies Record<ServerSelectorKey, ServerSelectorAttachment>

export function getServerSelectorAttachment(key: ServerSelectorKey): ServerSelectorAttachment {
  return serverSelectorRegistry[key]
}
