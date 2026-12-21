import { isRecordLike } from '@sim/utils/object'
import { normalizeEmail } from '@sim/utils/string'
import {
  requestSlackApi,
  type SlackApiResult,
  slackArray,
  slackObject,
  slackString,
} from '@/lib/internal/slack/client'
import { SLACK_SEARCH_SCOPES } from '@/ee/slack-search/lib/constants'

export class SlackSearchProviderError extends Error {
  constructor() {
    super('Slack could not complete the request. Check the bot connection and permissions.')
    this.name = 'SlackSearchProviderError'
  }
}

export class SlackSearchConfigurationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SlackSearchConfigurationError'
  }
}

function requireSuccess(result: SlackApiResult) {
  if (result.status < 200 || result.status >= 300 || result.data.ok !== true) {
    throw new SlackSearchProviderError()
  }
  return result.data
}

/** Verifies a workspace-installed bot and its granted scopes, never a user token. */
export async function verifySlackSearchBot(
  accessToken: string,
  signal?: AbortSignal,
  requiredScopes: readonly string[] = SLACK_SEARCH_SCOPES
) {
  const result = await requestSlackApi({ accessToken, method: 'auth.test', signal })
  const auth = requireSuccess(result)
  const teamId = slackString(auth, 'team_id')
  const botUserId = slackString(auth, 'user_id')
  const botId = slackString(auth, 'bot_id')
  if (!teamId || !botUserId || !botId || auth.is_enterprise_install === true) {
    throw new SlackSearchConfigurationError(
      'Slack Search requires a bot installed in a single Slack workspace'
    )
  }
  const missing = requiredScopes.filter((scope) => !result.grantedScopes?.includes(scope))
  if (missing.length)
    throw new SlackSearchConfigurationError(
      `Reinstall the Slack bot with these scopes: ${missing.join(', ')}`
    )
  const bot = slackObject(
    requireSuccess(
      await requestSlackApi({
        accessToken,
        method: 'bots.info',
        httpMethod: 'GET',
        query: { bot: botId },
        signal,
      })
    ),
    'bot'
  )
  const appId = bot && slackString(bot, 'app_id')
  if (!appId || bot?.id !== botId || bot.deleted === true) throw new SlackSearchProviderError()
  return {
    appId,
    teamId,
    botUserId,
    teamName: slackString(auth, 'team') ?? teamId,
    enterpriseId: slackString(auth, 'enterprise_id') ?? null,
  }
}

/** The Slack API is the sole source of the sender's email and active human identity. */
export async function getSlackSearchSender(
  accessToken: string,
  userId: string,
  teamId: string,
  signal?: AbortSignal
) {
  const data = requireSuccess(
    await requestSlackApi({
      accessToken,
      method: 'users.info',
      httpMethod: 'GET',
      query: { user: userId },
      signal,
    })
  )
  const user = slackObject(data, 'user')
  const profile = user && slackObject(user, 'profile')
  const email = profile && slackString(profile, 'email')
  if (
    !user ||
    user.id !== userId ||
    user.team_id !== teamId ||
    user.deleted !== false ||
    user.is_bot !== false ||
    user.is_app_user === true ||
    !email?.trim()
  ) {
    return null
  }
  return { email: normalizeEmail(email) }
}

/** One human member of the bot's workspace, as Slack's member list reports them. */
export interface SlackSearchMember {
  userId: string
  email: string
  timezone: string | null
}

/**
 * One page of the active human members of the bot's own workspace, by email; bots, apps,
 * deactivated accounts, guests from other workspaces and members without an email are skipped.
 * `rateLimited` is a page Slack refused for its rate limit, to be retried after the pause it asked for.
 */
export async function listSlackSearchMembers(
  accessToken: string,
  teamId: string,
  cursor: string | null,
  signal?: AbortSignal
): Promise<
  | { rateLimited: true; retryAfterMs: number | null }
  | { rateLimited: false; members: SlackSearchMember[]; next: string | null }
> {
  const result = await requestSlackApi({
    accessToken,
    method: 'users.list',
    httpMethod: 'GET',
    query: { limit: 200, ...(cursor ? { cursor } : {}) },
    signal,
    tolerateInvalidErrorJson: true,
  })
  if (result.status === 429 || result.data.error === 'ratelimited')
    return { rateLimited: true, retryAfterMs: result.retryAfterMs ?? null }
  const data = requireSuccess(result)
  const page = slackArray(data, 'members')
  /** A page without a member list is not an empty workspace; refusing it keeps the last list. */
  if (!page) throw new SlackSearchProviderError()
  const members: SlackSearchMember[] = []
  for (const entry of page) {
    if (!isRecordLike(entry)) continue
    const profile = slackObject(entry, 'profile')
    const email = profile && slackString(profile, 'email')
    const userId = slackString(entry, 'id')
    if (
      !userId ||
      !email?.trim() ||
      entry.team_id !== teamId ||
      entry.deleted !== false ||
      entry.is_bot !== false ||
      entry.is_app_user === true
    )
      continue
    members.push({
      userId,
      email: normalizeEmail(email),
      timezone: slackString(entry, 'tz') ?? null,
    })
  }
  const next = slackString(slackObject(data, 'response_metadata') ?? {}, 'next_cursor')
  return { rateLimited: false, members, next: next?.trim() ? next : null }
}
