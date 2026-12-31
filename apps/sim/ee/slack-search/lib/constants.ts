import { SLACK_SEARCH_SCOPES } from '@/lib/slack-search/constants'

export const SLACK_SHARED_SEARCH_BOT_SCOPES = [...SLACK_SEARCH_SCOPES, 'commands'] as const
/** A customer's own app must also read a channel mention back from Slack to confirm who sent it. */
export const SLACK_CUSTOM_SEARCH_BOT_SCOPES = [
  ...SLACK_SEARCH_SCOPES,
  'channels:history',
  'groups:history',
] as const
export const slackSearchBotScopes = (shared: boolean) =>
  shared ? SLACK_SHARED_SEARCH_BOT_SCOPES : SLACK_CUSTOM_SEARCH_BOT_SCOPES
export const SLACK_SEARCH_MAX_DURATION_SECONDS = 180
export const SLACK_SEARCH_CONCURRENCY = 2
export const SLACK_SEARCH_MAX_PENDING_TURNS = 20
export const SLACK_SEARCH_FAILED_ANSWER = 'I couldn’t complete this search. Please try again.'
export const SLACK_SEARCH_QUERY_TOO_LONG =
  'Please shorten your question to 2,000 characters or fewer and send it again.'
