import { airtableConnectorMeta } from '@/connectors/airtable/meta'
import { asanaConnectorMeta } from '@/connectors/asana/meta'
import { ashbyConnectorMeta } from '@/connectors/ashby/meta'
import { azureDevopsConnectorMeta } from '@/connectors/azure-devops/meta'
import { bitbucketConnectorMeta } from '@/connectors/bitbucket/meta'
import { boxConnectorMeta } from '@/connectors/box/meta'
import { circlebackConnectorMeta } from '@/connectors/circleback/meta'
import { clickupConnectorMeta } from '@/connectors/clickup/meta'
import { codaConnectorMeta } from '@/connectors/coda/meta'
import { confluenceConnectorMeta } from '@/connectors/confluence/meta'
import { databricksConnectorMeta } from '@/connectors/databricks/meta'
import { discordConnectorMeta } from '@/connectors/discord/meta'
import { docusignConnectorMeta } from '@/connectors/docusign/meta'
import { dropboxConnectorMeta } from '@/connectors/dropbox/meta'
import { fathomConnectorMeta } from '@/connectors/fathom/meta'
import { firefliesConnectorMeta } from '@/connectors/fireflies/meta'
import { githubConnectorMeta } from '@/connectors/github/meta'
import { gitlabConnectorMeta } from '@/connectors/gitlab/meta'
import { gmailConnectorMeta } from '@/connectors/gmail/meta'
import { gongConnectorMeta } from '@/connectors/gong/meta'
import { googleCalendarConnectorMeta } from '@/connectors/google-calendar/meta'
import { googleChatConnectorMeta } from '@/connectors/google-chat/meta'
import { googleDocsConnectorMeta } from '@/connectors/google-docs/meta'
import { googleDriveConnectorMeta } from '@/connectors/google-drive/meta'
import { googleFormsConnectorMeta } from '@/connectors/google-forms/meta'
import { googleMeetConnectorMeta } from '@/connectors/google-meet/meta'
import { googleSheetsConnectorMeta } from '@/connectors/google-sheets/meta'
import { googleSlidesConnectorMeta } from '@/connectors/google-slides/meta'
import { googleVaultConnectorMeta } from '@/connectors/google-vault/meta'
import { grainConnectorMeta } from '@/connectors/grain/meta'
import { granolaConnectorMeta } from '@/connectors/granola/meta'
import { greenhouseConnectorMeta } from '@/connectors/greenhouse/meta'
import { helpScoutConnectorMeta } from '@/connectors/helpscout/meta'
import { hubspotConnectorMeta } from '@/connectors/hubspot/meta'
import { incidentioConnectorMeta } from '@/connectors/incidentio/meta'
import { intercomConnectorMeta } from '@/connectors/intercom/meta'
import { jiraConnectorMeta } from '@/connectors/jira/meta'
import { jsmConnectorMeta } from '@/connectors/jsm/meta'
import { linearConnectorMeta } from '@/connectors/linear/meta'
import { microsoftExcelConnectorMeta } from '@/connectors/microsoft-excel/meta'
import { microsoftTeamsConnectorMeta } from '@/connectors/microsoft-teams/meta'
import { mintlifyConnectorMeta } from '@/connectors/mintlify/meta'
import { mondayConnectorMeta } from '@/connectors/monday/meta'
import { notionConnectorMeta } from '@/connectors/notion/meta'
import { obsidianConnectorMeta } from '@/connectors/obsidian/meta'
import { onedriveConnectorMeta } from '@/connectors/onedrive/meta'
import { otterConnectorMeta } from '@/connectors/otter/meta'
import { outlookConnectorMeta } from '@/connectors/outlook/meta'
import { pagerdutyConnectorMeta } from '@/connectors/pagerduty/meta'
import { planeConnectorMeta } from '@/connectors/plane/meta'
import { redditConnectorMeta } from '@/connectors/reddit/meta'
import { rootlyConnectorMeta } from '@/connectors/rootly/meta'
import { s3ConnectorMeta } from '@/connectors/s3/meta'
import { salesforceConnectorMeta } from '@/connectors/salesforce/meta'
import { sentryConnectorMeta } from '@/connectors/sentry/meta'
import { servicenowConnectorMeta } from '@/connectors/servicenow/meta'
import { sftpConnectorMeta } from '@/connectors/sftp/meta'
import { sharepointConnectorMeta } from '@/connectors/sharepoint/meta'
import { slackConnectorMeta } from '@/connectors/slack/meta'
import { trelloConnectorMeta } from '@/connectors/trello/meta'
import { typeformConnectorMeta } from '@/connectors/typeform/meta'
import type { ConnectorMeta, ConnectorMetaRegistry } from '@/connectors/types'
import { webflowConnectorMeta } from '@/connectors/webflow/meta'
import { websiteConnectorMeta } from '@/connectors/website/meta'
import { wordpressConnectorMeta } from '@/connectors/wordpress/meta'
import { workdayConnectorMeta } from '@/connectors/workday/meta'
import { xConnectorMeta } from '@/connectors/x/meta'
import { youtubeConnectorMeta } from '@/connectors/youtube/meta'
import { zendeskConnectorMeta } from '@/connectors/zendesk/meta'
import { zohoDeskConnectorMeta } from '@/connectors/zoho-desk/meta'
import { zoomConnectorMeta } from '@/connectors/zoom/meta'

const CONNECTOR_METAS = {
  airtable: airtableConnectorMeta,
  asana: asanaConnectorMeta,
  ashby: ashbyConnectorMeta,
  azure_devops: azureDevopsConnectorMeta,
  bitbucket: bitbucketConnectorMeta,
  box: boxConnectorMeta,
  circleback: circlebackConnectorMeta,
  clickup: clickupConnectorMeta,
  coda: codaConnectorMeta,
  confluence: confluenceConnectorMeta,
  databricks: databricksConnectorMeta,
  discord: discordConnectorMeta,
  docusign: docusignConnectorMeta,
  dropbox: dropboxConnectorMeta,
  fathom: fathomConnectorMeta,
  fireflies: firefliesConnectorMeta,
  github: githubConnectorMeta,
  gitlab: gitlabConnectorMeta,
  gmail: gmailConnectorMeta,
  gong: gongConnectorMeta,
  google_calendar: googleCalendarConnectorMeta,
  google_chat: googleChatConnectorMeta,
  google_docs: googleDocsConnectorMeta,
  google_drive: googleDriveConnectorMeta,
  google_forms: googleFormsConnectorMeta,
  google_meet: googleMeetConnectorMeta,
  google_sheets: googleSheetsConnectorMeta,
  google_slides: googleSlidesConnectorMeta,
  google_vault: googleVaultConnectorMeta,
  grain: grainConnectorMeta,
  granola: granolaConnectorMeta,
  greenhouse: greenhouseConnectorMeta,
  helpscout: helpScoutConnectorMeta,
  hubspot: hubspotConnectorMeta,
  incidentio: incidentioConnectorMeta,
  intercom: intercomConnectorMeta,
  jira: jiraConnectorMeta,
  jsm: jsmConnectorMeta,
  linear: linearConnectorMeta,
  microsoft_excel: microsoftExcelConnectorMeta,
  microsoft_teams: microsoftTeamsConnectorMeta,
  mintlify: mintlifyConnectorMeta,
  monday: mondayConnectorMeta,
  notion: notionConnectorMeta,
  obsidian: obsidianConnectorMeta,
  onedrive: onedriveConnectorMeta,
  otter: otterConnectorMeta,
  outlook: outlookConnectorMeta,
  pagerduty: pagerdutyConnectorMeta,
  plane: planeConnectorMeta,
  reddit: redditConnectorMeta,
  rootly: rootlyConnectorMeta,
  s3: s3ConnectorMeta,
  salesforce: salesforceConnectorMeta,
  sentry: sentryConnectorMeta,
  servicenow: servicenowConnectorMeta,
  sftp: sftpConnectorMeta,
  sharepoint: sharepointConnectorMeta,
  slack: slackConnectorMeta,
  trello: trelloConnectorMeta,
  typeform: typeformConnectorMeta,
  webflow: webflowConnectorMeta,
  website: websiteConnectorMeta,
  wordpress: wordpressConnectorMeta,
  workday: workdayConnectorMeta,
  x: xConnectorMeta,
  youtube: youtubeConnectorMeta,
  zendesk: zendeskConnectorMeta,
  zoho_desk: zohoDeskConnectorMeta,
  zoom: zoomConnectorMeta,
} satisfies ConnectorMetaRegistry

/** A connector id. `CONNECTOR_REGISTRY` must key exactly these, which its type enforces. */
export type ConnectorId = keyof typeof CONNECTOR_METAS

/**
 * Client-safe registry of connector metadata. Imports each connector's `meta.ts`
 * (never the runtime module), so it carries no server-only code and can be used
 * from client components — the metadata counterpart to the full
 * `CONNECTOR_REGISTRY` in `@/connectors/registry.server`, mirroring the
 * `BLOCK_META_REGISTRY` split in `@/blocks/registry`.
 */
export const CONNECTOR_META_REGISTRY: ConnectorMetaRegistry = CONNECTOR_METAS

/**
 * Look up a single connector's metadata by ID. Returns `undefined` for unknown IDs.
 */
export function getConnectorMeta(connectorId: string): ConnectorMeta | undefined {
  return CONNECTOR_META_REGISTRY[connectorId]
}

/**
 * Return all connector metadata as an ID-keyed record.
 */
export function getAllConnectorMeta(): ConnectorMetaRegistry {
  return CONNECTOR_META_REGISTRY
}
