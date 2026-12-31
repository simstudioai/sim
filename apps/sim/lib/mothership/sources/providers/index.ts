import { confluenceSource } from '@/lib/mothership/sources/providers/confluence'
import { githubSource } from '@/lib/mothership/sources/providers/github'
import { googleDriveSource } from '@/lib/mothership/sources/providers/google-drive'
import { jiraSource } from '@/lib/mothership/sources/providers/jira'
import { linearSource } from '@/lib/mothership/sources/providers/linear'
import { slackSource } from '@/lib/mothership/sources/providers/slack'
import {
  SOURCE_PROVIDER_KEYS,
  type SourceProvider,
  type SourceProviderKey,
} from '@/lib/mothership/sources/types'

export const SOURCE_PROVIDERS: Record<SourceProviderKey, SourceProvider> = {
  slack: slackSource,
  'google-drive': googleDriveSource,
  confluence: confluenceSource,
  jira: jiraSource,
  linear: linearSource,
  github: githubSource,
}

export function sourceProvider(key: string): SourceProvider | undefined {
  return SOURCE_PROVIDER_KEYS.some((known) => known === key)
    ? SOURCE_PROVIDERS[key as SourceProviderKey]
    : undefined
}

export function sourceProviderForCredential(
  providerId: string | null | undefined
): SourceProvider | undefined {
  return Object.values(SOURCE_PROVIDERS).find(
    ({ credentialProviderId }) => credentialProviderId === providerId
  )
}
