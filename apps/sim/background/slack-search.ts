import { task } from '@trigger.dev/sdk'
import {
  SLACK_SEARCH_CONCURRENCY,
  SLACK_SEARCH_MAX_DURATION_SECONDS,
} from '@/ee/slack-search/lib/constants'
import { handleSlackSearchMessage } from '@/ee/slack-search/lib/handlers/search-message'

export const slackSearchTask = task({
  id: 'slack-search',
  retry: { maxAttempts: 1 },
  queue: { concurrencyLimit: SLACK_SEARCH_CONCURRENCY },
  maxDuration: SLACK_SEARCH_MAX_DURATION_SECONDS + 30,
  run: (payload: unknown) => handleSlackSearchMessage(payload),
})
