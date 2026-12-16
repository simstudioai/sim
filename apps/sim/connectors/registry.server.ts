import { airtableConnector } from '@/connectors/airtable'
import { asanaConnector } from '@/connectors/asana'
import { ashbyConnector } from '@/connectors/ashby'
import { azureDevopsConnector } from '@/connectors/azure-devops'
import { bitbucketConnector } from '@/connectors/bitbucket'
import { boxConnector } from '@/connectors/box'
import { circlebackConnector } from '@/connectors/circleback'
import { clickupConnector } from '@/connectors/clickup'
import { codaConnector } from '@/connectors/coda'
import { confluenceConnector } from '@/connectors/confluence'
import { databricksConnector } from '@/connectors/databricks'
import { discordConnector } from '@/connectors/discord'
import { docusignConnector } from '@/connectors/docusign'
import { dropboxConnector } from '@/connectors/dropbox'
import { fathomConnector } from '@/connectors/fathom'
import { firefliesConnector } from '@/connectors/fireflies'
import { githubConnector } from '@/connectors/github'
import { gitlabConnector } from '@/connectors/gitlab'
import { gmailConnector } from '@/connectors/gmail'
import { gongConnector } from '@/connectors/gong'
import { googleCalendarConnector } from '@/connectors/google-calendar'
import { googleChatConnector } from '@/connectors/google-chat'
import { googleDocsConnector } from '@/connectors/google-docs'
import { googleDriveConnector } from '@/connectors/google-drive'
import { googleFormsConnector } from '@/connectors/google-forms'
import { googleMeetConnector } from '@/connectors/google-meet'
import { googleSheetsConnector } from '@/connectors/google-sheets'
import { googleSlidesConnector } from '@/connectors/google-slides'
import { googleVaultConnector } from '@/connectors/google-vault'
import { grainConnector } from '@/connectors/grain'
import { granolaConnector } from '@/connectors/granola'
import { greenhouseConnector } from '@/connectors/greenhouse'
import { helpScoutConnector } from '@/connectors/helpscout'
import { hubspotConnector } from '@/connectors/hubspot'
import { incidentioConnector } from '@/connectors/incidentio'
import { intercomConnector } from '@/connectors/intercom'
import { jiraConnector } from '@/connectors/jira'
import { jsmConnector } from '@/connectors/jsm'
import { linearConnector } from '@/connectors/linear'
import { microsoftExcelConnector } from '@/connectors/microsoft-excel'
import { microsoftTeamsConnector } from '@/connectors/microsoft-teams'
import { mintlifyConnector } from '@/connectors/mintlify'
import { mondayConnector } from '@/connectors/monday'
import { notionConnector } from '@/connectors/notion'
import { obsidianConnector } from '@/connectors/obsidian'
import { onedriveConnector } from '@/connectors/onedrive'
import { otterConnector } from '@/connectors/otter'
import { outlookConnector } from '@/connectors/outlook'
import { pagerdutyConnector } from '@/connectors/pagerduty'
import { planeConnector } from '@/connectors/plane'
import { redditConnector } from '@/connectors/reddit'
import type { ConnectorId } from '@/connectors/registry'
import { rootlyConnector } from '@/connectors/rootly'
import { s3Connector } from '@/connectors/s3'
import { salesforceConnector } from '@/connectors/salesforce'
import { sentryConnector } from '@/connectors/sentry'
import { servicenowConnector } from '@/connectors/servicenow'
import { sftpConnector } from '@/connectors/sftp'
import { sharepointConnector } from '@/connectors/sharepoint'
import { slackConnector } from '@/connectors/slack'
import { trelloConnector } from '@/connectors/trello'
import { typeformConnector } from '@/connectors/typeform'
import type { ConnectorConfig, ConnectorRegistry } from '@/connectors/types'
import { webflowConnector } from '@/connectors/webflow'
import { websiteConnector } from '@/connectors/website'
import { wordpressConnector } from '@/connectors/wordpress'
import { workdayConnector } from '@/connectors/workday'
import { xConnector } from '@/connectors/x'
import { youtubeConnector } from '@/connectors/youtube'
import { zendeskConnector } from '@/connectors/zendesk'
import { zohoDeskConnector } from '@/connectors/zoho-desk'
import { zoomConnector } from '@/connectors/zoom'

/**
 * Full connector registry, including the server-only runtime functions
 * (`listDocuments`, `getDocument`, `validateConfig`). Used by the sync engine and
 * knowledge API routes. Client code must use the metadata-only
 * `CONNECTOR_META_REGISTRY` from `@/connectors/registry` instead, so server-only
 * dependencies (e.g. `undici`) never enter the client bundle.
 */
export const CONNECTOR_REGISTRY: ConnectorRegistry = {
  airtable: airtableConnector,
  asana: asanaConnector,
  ashby: ashbyConnector,
  azure_devops: azureDevopsConnector,
  bitbucket: bitbucketConnector,
  box: boxConnector,
  circleback: circlebackConnector,
  clickup: clickupConnector,
  coda: codaConnector,
  confluence: confluenceConnector,
  databricks: databricksConnector,
  discord: discordConnector,
  docusign: docusignConnector,
  dropbox: dropboxConnector,
  fathom: fathomConnector,
  fireflies: firefliesConnector,
  github: githubConnector,
  gitlab: gitlabConnector,
  gmail: gmailConnector,
  gong: gongConnector,
  google_calendar: googleCalendarConnector,
  google_chat: googleChatConnector,
  google_docs: googleDocsConnector,
  google_drive: googleDriveConnector,
  google_forms: googleFormsConnector,
  google_meet: googleMeetConnector,
  google_sheets: googleSheetsConnector,
  google_slides: googleSlidesConnector,
  google_vault: googleVaultConnector,
  grain: grainConnector,
  granola: granolaConnector,
  greenhouse: greenhouseConnector,
  helpscout: helpScoutConnector,
  hubspot: hubspotConnector,
  incidentio: incidentioConnector,
  intercom: intercomConnector,
  jira: jiraConnector,
  jsm: jsmConnector,
  linear: linearConnector,
  microsoft_excel: microsoftExcelConnector,
  microsoft_teams: microsoftTeamsConnector,
  mintlify: mintlifyConnector,
  monday: mondayConnector,
  notion: notionConnector,
  obsidian: obsidianConnector,
  onedrive: onedriveConnector,
  otter: otterConnector,
  outlook: outlookConnector,
  pagerduty: pagerdutyConnector,
  plane: planeConnector,
  reddit: redditConnector,
  rootly: rootlyConnector,
  s3: s3Connector,
  salesforce: salesforceConnector,
  sentry: sentryConnector,
  servicenow: servicenowConnector,
  sftp: sftpConnector,
  sharepoint: sharepointConnector,
  slack: slackConnector,
  trello: trelloConnector,
  typeform: typeformConnector,
  webflow: webflowConnector,
  website: websiteConnector,
  wordpress: wordpressConnector,
  workday: workdayConnector,
  x: xConnector,
  youtube: youtubeConnector,
  zendesk: zendeskConnector,
  zoho_desk: zohoDeskConnector,
  zoom: zoomConnector,
} satisfies Record<ConnectorId, ConnectorConfig>
