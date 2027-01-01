import { getBaseUrl } from '@/lib/core/utils/urls'
import { organizationRoutes } from '@/lib/navigation/paths'

export function slackSearchOnboardingPath(token: string) {
  return `/slack-search/connect/${encodeURIComponent(token)}`
}

/** Keeps Slack retry context on the existing source connection page. */
export function slackSearchIntegrationsPath(organizationId: string, token: string) {
  return `${organizationRoutes(organizationId).integrations}?${new URLSearchParams({ slack: token })}`
}

/** The destination is application-authored; model-generated links never enter onboarding. */
export function slackSearchOnboardingUrl(token: string) {
  return new URL(slackSearchOnboardingPath(token), getBaseUrl()).href
}

export const SLACK_SEARCH_CONNECT_ACCOUNT =
  'Get started with Sim to search your organization from Slack. Sign in or create an account using your Slack email, then complete your organization’s invitation or SSO setup.'
/** Added for a customer's own app, where a member is known by their Slack account and not by email. */
export const SLACK_SEARCH_OTHER_EMAIL =
  'Already use Sim with a different email? Connect this Slack account under Integrations in Sim, then ask again.'
export const SLACK_SEARCH_CONNECT_SLACK =
  'Connect your Slack account in Sim so I can confirm it’s you, then retry this question. If Slack isn’t listed there, ask an organization admin to add it.'
export const SLACK_SEARCH_CONNECT_SOURCES =
  'Connect your accounts in Sim, then retry this question.'
